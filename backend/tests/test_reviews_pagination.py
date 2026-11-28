"""Public review list: server-side sorting and pagination.

Reviews are written directly with `source="admin"`, because the user-review
trigger requires a completed purchase; the ordering logic under test is the same
for both sources.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Review

BASE = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)


def add_review(
    db: Session,
    product_id: int,
    *,
    author: str,
    rating: int,
    displayed_at: datetime,
    published: bool = True,
) -> Review:
    review = Review(
        user_id=None,
        product_id=product_id,
        rating=rating,
        body=f"Body by {author}",
        source="admin",
        author_name=author,
        is_published=published,
        displayed_at=displayed_at,
        created_at=displayed_at,
        updated_at=displayed_at,
    )
    db.add(review)
    db.flush()
    return review


@pytest.fixture()
def reviewed_product(test_db_session: Session, sample_products: dict) -> int:
    """One product with five published reviews: dates descend, ratings differ."""
    product = sample_products["gpu"]
    for index, (days, rating) in enumerate([(5, 3), (4, 5), (3, 5), (2, 4), (1, 5)]):
        add_review(
            test_db_session,
            product.id,
            author=f"Автор {index}",
            rating=rating,
            displayed_at=BASE + timedelta(days=days),
        )
    add_review(
        test_db_session,
        product.id,
        author="Черновик",
        rating=5,
        displayed_at=BASE + timedelta(days=9),
        published=False,
    )
    return product.id


def test_newest_sort_is_applied_before_pagination(
    api_client: TestClient, reviewed_product: int
):
    first = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 1, "page_size": 2},
    )
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["total"] == 5
    assert body["total_pages"] == 3
    assert body["page_size"] == 2
    # Default sort keeps the historic behavior: most recently displayed first.
    assert [item["reviewer_name"] for item in body["items"]] == ["Автор 0", "Автор 1"]

    second = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 2, "page_size": 2, "sort": "newest"},
    ).json()
    assert [item["reviewer_name"] for item in second["items"]] == ["Автор 2", "Автор 3"]


def test_oldest_sort_reverses_the_whole_collection_before_slicing(
    api_client: TestClient, reviewed_product: int
):
    page = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 1, "page_size": 2, "sort": "oldest"},
    ).json()
    assert [item["reviewer_name"] for item in page["items"]] == ["Автор 4", "Автор 3"]
    last = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 3, "page_size": 2, "sort": "oldest"},
    ).json()
    assert [item["reviewer_name"] for item in last["items"]] == ["Автор 0"]


def test_rating_sort_uses_newest_as_secondary_order(
    api_client: TestClient, reviewed_product: int
):
    body = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 1, "page_size": 5, "sort": "rating"},
    ).json()
    # 5-star reviews first, newest first inside the same rating, then 4, then 3.
    assert [item["reviewer_name"] for item in body["items"]] == [
        "Автор 1",
        "Автор 2",
        "Автор 4",
        "Автор 3",
        "Автор 0",
    ]
    assert [item["rating"] for item in body["items"]] == [5, 5, 5, 4, 3]


def test_equal_dates_and_ratings_keep_a_stable_id_order(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    product = sample_products["cpu"]
    moment = BASE + timedelta(days=3)
    ids = [
        add_review(
            test_db_session,
            product.id,
            author=f"Tie {index}",
            rating=4,
            displayed_at=moment,
        ).id
        for index in range(4)
    ]

    newest = api_client.get(
        f"/api/v1/products/{product.id}/reviews",
        params={"page": 1, "page_size": 4},
    ).json()
    assert [item["id"] for item in newest["items"]] == sorted(ids, reverse=True)

    oldest = api_client.get(
        f"/api/v1/products/{product.id}/reviews",
        params={"page": 1, "page_size": 4, "sort": "oldest"},
    ).json()
    assert [item["id"] for item in oldest["items"]] == sorted(ids)

    # Two one-item pages of the same total order never repeat a review.
    seen = []
    for page in range(1, 5):
        chunk = api_client.get(
            f"/api/v1/products/{product.id}/reviews",
            params={"page": page, "page_size": 1, "sort": "rating"},
        ).json()
        seen.extend(item["id"] for item in chunk["items"])
    assert sorted(seen) == sorted(ids)


def test_unpublished_reviews_are_never_listed(
    api_client: TestClient, reviewed_product: int
):
    body = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 1, "page_size": 50},
    ).json()
    assert body["total"] == 5
    assert "Черновик" not in [item["reviewer_name"] for item in body["items"]]
    # The average rating covers published reviews only.
    assert body["average_rating"] == pytest.approx((3 + 5 + 5 + 4 + 5) / 5)


def test_page_boundaries_return_an_empty_last_page(
    api_client: TestClient, reviewed_product: int
):
    body = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews",
        params={"page": 4, "page_size": 2, "sort": "oldest"},
    ).json()
    assert body["items"] == []
    assert body["total"] == 5
    assert body["total_pages"] == 3


@pytest.mark.parametrize(
    "params",
    [
        {"sort": "popular"},
        {"sort": ""},
        {"page": 0},
        {"page_size": 0},
        {"page_size": 51},
    ],
)
def test_invalid_pagination_and_sort_parameters_are_rejected(
    api_client: TestClient, reviewed_product: int, params: dict
):
    response = api_client.get(
        f"/api/v1/products/{reviewed_product}/reviews", params=params
    )
    assert response.status_code == 422, response.text


def test_reviews_of_a_missing_product_are_404(api_client: TestClient):
    assert api_client.get("/api/v1/products/999999999/reviews").status_code == 404
