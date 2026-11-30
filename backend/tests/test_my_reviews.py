"""Private own-reviews list: ownership, ordering, pagination, product data.

Two things shape these tests. The PostgreSQL trigger `trg_reviews_require_purchase`
rejects a user review without a completed order for the same product, so every
reviewed product is bought first through one demo order. And admin-authored
reviews carry no `user_id` at all, which is exactly why they can never appear in an
owner-scoped list.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Order, OrderItem, Product, ProductImage, Review
from tests.conftest import create_account

BASE = datetime(2026, 2, 1, 9, 0, tzinfo=UTC)


def buy_products(db: Session, user_id: int, product_ids: list[int]) -> Order:
    """One completed demo order covering every product, so reviews may be written."""
    products = [db.get(Product, product_id) for product_id in product_ids]
    order = Order(
        user_id=user_id,
        status="completed_demo",
        total_amount=sum(
            (product.price for product in products if product is not None), Decimal(0)
        ),
        item_count=len(products),
    )
    db.add(order)
    db.flush()
    for product in products:
        assert product is not None
        db.add(
            OrderItem(
                order_id=order.id,
                kind="product",
                product_id=product.id,
                sku_snapshot=product.sku,
                name_snapshot=product.name,
                unit_price=product.price,
                quantity=1,
                specs_snapshot=[],
            )
        )
    db.flush()
    return order


def add_review(
    db: Session,
    user_id: int,
    product_id: int,
    *,
    rating: int = 5,
    body: str = "Отзыв",
    created_at: datetime = BASE,
    store_reply: str | None = None,
    published: bool = True,
) -> Review:
    review = Review(
        user_id=user_id,
        product_id=product_id,
        rating=rating,
        body=body,
        source="user",
        is_published=published,
        store_reply=store_reply,
        displayed_at=created_at,
        created_at=created_at,
        updated_at=created_at,
    )
    db.add(review)
    db.flush()
    return review


def make_products(db: Session, count: int, prefix: str = "myrev") -> list[Product]:
    """`count` extra active products of the sample catalog's first type."""
    template = db.scalar(select(Product).limit(1))
    assert template is not None, "sample_products must be created first"
    created: list[Product] = []
    for index in range(count):
        product = Product(
            product_type_id=template.product_type_id,
            manufacturer_id=template.manufacturer_id,
            slug=f"{prefix}-product-{index}",
            sku=f"{prefix.upper()}-{index}",
            name=f"Товар отзывов {index}",
            description="Товар для проверки приватного списка отзывов",
            price=Decimal("1000.00") + index,
            stock_quantity=5,
            on_sale=False,
            is_active=True,
        )
        db.add(product)
        db.flush()
        db.add(
            ProductImage(
                product_id=product.id,
                image_url=f"/media/{prefix}-{index}.webp",
                alt_text=product.name,
                sort_order=0,
            )
        )
        created.append(product)
    db.flush()
    return created


def seed_reviews(
    db: Session,
    account: dict,
    sample_ids: list[int],
    count: int,
    prefix: str = "bulk",
) -> list[Review]:
    """Buy and review `count` products for one account; returns the reviews."""
    product_ids = list(sample_ids[:count])
    extra = count - len(product_ids)
    if extra > 0:
        product_ids += [product.id for product in make_products(db, extra, prefix)]
    if not product_ids:
        return []
    buy_products(db, account["id"], product_ids)
    return [
        add_review(
            db,
            account["id"],
            product_id,
            rating=5 - (index % 4),
            body=f"Отзыв номер {index}",
            created_at=BASE + timedelta(minutes=index),
        )
        for index, product_id in enumerate(product_ids)
    ]


@pytest.fixture()
def reviewer(api_client: TestClient, test_db_session: Session, sample_products: dict):
    """A registered account owning one review of every sample product."""
    account = create_account(api_client)
    reviews = seed_reviews(
        test_db_session, account, [p.id for p in sample_products.values()], 8
    )
    assert len(reviews) == 8
    return account


def list_reviews(client: TestClient, account: dict, **params) -> dict:
    response = client.get(
        "/api/v1/profile/reviews", headers=account["headers"], params=params
    )
    assert response.status_code == 200, response.text
    return response.json()


def catalog_cover(client: TestClient, slug: str) -> str:
    """The cover image the public product page reports for a slug."""
    detail = client.get(f"/api/v1/products/{slug}")
    assert detail.status_code == 200, detail.text
    return detail.json()["cover_image_url"]


# ── Authentication and ownership ─────────────────────────────────────────────


def test_my_reviews_requires_authentication(api_client: TestClient):
    assert api_client.get("/api/v1/profile/reviews").status_code == 401


def test_list_returns_only_the_calling_accounts_reviews(
    api_client: TestClient, reviewer: dict, sample_products: dict
):
    intruder = create_account(api_client)

    own = list_reviews(api_client, reviewer, page_size=50)
    assert own["total"] == len(sample_products)
    assert {item["product_id"] for item in own["items"]} == {
        product.id for product in sample_products.values()
    }

    # A second account sees nothing of the first one, whatever the parameters say.
    other = list_reviews(api_client, intruder, page_size=50)
    assert other["items"] == []
    assert other["total"] == 0
    # There is no account parameter that could widen the scope.
    for key in ("user_id", "account_id", "owner_id"):
        assert key not in other


def test_another_accounts_reviews_never_leak_through_pagination(
    api_client: TestClient, reviewer: dict
):
    intruder = create_account(api_client)
    for page in (1, 2, 3, 4):
        body = list_reviews(api_client, intruder, page=page, page_size=1)
        assert body["items"] == []
        assert body["total"] == 0
        assert body["total_pages"] == 1


def test_admin_authored_reviews_are_excluded(
    api_client: TestClient,
    test_db_session: Session,
    reviewer: dict,
    sample_products: dict,
):
    product = sample_products["gpu"]
    admin_review = Review(
        user_id=None,
        product_id=product.id,
        rating=5,
        body="Отзыв от магазина",
        source="admin",
        author_name="Магазин",
        is_published=True,
        displayed_at=BASE + timedelta(days=30),
        created_at=BASE + timedelta(days=30),
        updated_at=BASE + timedelta(days=30),
    )
    test_db_session.add(admin_review)
    test_db_session.flush()

    body = list_reviews(api_client, reviewer, page_size=50)
    assert admin_review.id not in [item["id"] for item in body["items"]]
    assert "Отзыв от магазина" not in [item["body"] for item in body["items"]]
    assert body["total"] == len(sample_products)


def test_unpublished_own_review_is_listed_and_counted_once(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    product = make_products(test_db_session, 1, prefix="draft")[0]
    buy_products(test_db_session, account["id"], [product.id])
    draft = add_review(
        test_db_session,
        account["id"],
        product.id,
        body="Мой неопубликованный отзыв",
        published=False,
    )

    body = list_reviews(api_client, account)
    assert [item["id"] for item in body["items"]] == [draft.id]

    profile = api_client.get("/api/v1/profile", headers=account["headers"])
    assert profile.status_code == 200, profile.text
    assert body["total"] == profile.json()["review_count"] == 1


def test_empty_list_for_an_account_without_reviews(api_client: TestClient):
    account = create_account(api_client)
    assert list_reviews(api_client, account) == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 10,
        "total_pages": 1,
    }


# ── Pagination ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("count", "page_size", "expected_pages", "expected_first_page_items"),
    [
        (0, 10, 1, 0),
        (1, 10, 1, 1),
        (10, 10, 1, 10),
        (11, 10, 2, 10),
        (20, 10, 2, 10),
        (50, 50, 1, 50),
        (51, 50, 2, 50),
    ],
)
def test_page_counts_for_boundary_totals(
    api_client: TestClient,
    test_db_session: Session,
    sample_products: dict,
    count: int,
    page_size: int,
    expected_pages: int,
    expected_first_page_items: int,
):
    account = create_account(api_client)
    seed_reviews(
        test_db_session,
        account,
        [product.id for product in sample_products.values()],
        count,
        prefix=f"boundary-{count}",
    )
    stored = test_db_session.scalar(
        select(func.count(Review.id)).where(Review.user_id == account["id"])
    )
    assert stored == count

    first = list_reviews(api_client, account, page=1, page_size=page_size)
    assert first["total"] == count
    assert first["page"] == 1
    assert first["page_size"] == page_size
    assert first["total_pages"] == expected_pages
    assert len(first["items"]) == expected_first_page_items

    last = list_reviews(api_client, account, page=expected_pages, page_size=page_size)
    assert len(last["items"]) == count - (expected_pages - 1) * page_size


def test_default_page_and_page_size(api_client: TestClient, reviewer: dict):
    body = list_reviews(api_client, reviewer)
    assert body["page"] == 1
    assert body["page_size"] == 10
    assert len(body["items"]) == min(10, body["total"])


@pytest.mark.parametrize("page_size", [10, 20, 50])
def test_accepted_page_sizes(api_client: TestClient, reviewer: dict, page_size: int):
    body = list_reviews(api_client, reviewer, page_size=page_size)
    assert body["page_size"] == page_size
    assert len(body["items"]) == min(page_size, body["total"])


def test_page_size_above_the_maximum_is_rejected(
    api_client: TestClient, reviewer: dict
):
    response = api_client.get(
        "/api/v1/profile/reviews",
        headers=reviewer["headers"],
        params={"page_size": 51},
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize(
    "params",
    [
        {"page": 0},
        {"page": -1},
        {"page_size": 0},
        {"page_size": -5},
        {"page": "abc"},
        {"page_size": "abc"},
    ],
)
def test_invalid_pagination_parameters_are_rejected(
    api_client: TestClient, reviewer: dict, params: dict
):
    response = api_client.get(
        "/api/v1/profile/reviews", headers=reviewer["headers"], params=params
    )
    assert response.status_code == 422, response.text


def test_page_beyond_the_last_returns_an_empty_slice_and_the_real_total(
    api_client: TestClient, reviewer: dict
):
    total = list_reviews(api_client, reviewer, page_size=50)["total"]
    beyond = list_reviews(api_client, reviewer, page=total + 5, page_size=1)
    assert beyond["items"] == []
    assert beyond["total"] == total
    assert beyond["total_pages"] == total


# ── Ordering ─────────────────────────────────────────────────────────────────


def test_newest_submission_first_regardless_of_publication_and_update_dates(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    products = make_products(test_db_session, 2, prefix="order")
    buy_products(test_db_session, account["id"], [p.id for p in products])
    older = add_review(
        test_db_session,
        account["id"],
        products[0].id,
        body="Отправлен раньше",
        created_at=BASE + timedelta(days=10),
    )
    newer = add_review(
        test_db_session,
        account["id"],
        products[1].id,
        body="Отправлен позже",
        created_at=BASE + timedelta(days=20),
    )
    # A newer modification or publication date must not reorder the list.
    older.updated_at = BASE + timedelta(days=90)
    older.displayed_at = BASE + timedelta(days=90)
    newer.displayed_at = BASE + timedelta(days=5)
    test_db_session.flush()

    body = list_reviews(api_client, account)
    assert [item["id"] for item in body["items"]] == [newer.id, older.id]


def test_equal_timestamps_keep_a_stable_id_order_across_pages(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    products = make_products(test_db_session, 5, prefix="tie")
    buy_products(test_db_session, account["id"], [p.id for p in products])
    moment = BASE + timedelta(days=300)
    ids = [
        add_review(
            test_db_session,
            account["id"],
            product.id,
            body=f"Одинаковая дата {index}",
            created_at=moment,
        ).id
        for index, product in enumerate(products)
    ]

    first = list_reviews(api_client, account, page=1, page_size=5)
    assert [item["id"] for item in first["items"]] == sorted(ids, reverse=True)

    seen: list[int] = []
    total = first["total"]
    for page in range(1, total + 1):
        seen.extend(
            item["id"]
            for item in list_reviews(api_client, account, page=page, page_size=1)[
                "items"
            ]
        )
    assert len(seen) == len(set(seen)), "a review must never be served twice"
    assert sorted(seen) == sorted(ids)


# ── Response content ─────────────────────────────────────────────────────────


def test_item_contains_the_current_product_identity(
    api_client: TestClient,
    test_db_session: Session,
    reviewer: dict,
    sample_products: dict,
):
    product = sample_products["gpu"]
    stored = test_db_session.get(Product, product.id)
    assert stored is not None
    # Current state, not a snapshot: a later price change is what the list shows.
    stored.price = Decimal("77777.00")
    test_db_session.flush()

    body = list_reviews(api_client, reviewer, page_size=50)
    item = next(item for item in body["items"] if item["product_id"] == product.id)

    assert item["product"]["id"] == product.id
    assert item["product"]["slug"] == stored.slug
    assert item["product"]["name"] == stored.name
    assert item["product"]["category"] == stored.product_type.category.name
    assert Decimal(str(item["product"]["price"])) == Decimal("77777.00")
    # The private list and the public product page agree on the cover image.
    assert item["product"]["cover_image_url"] == catalog_cover(api_client, stored.slug)


def test_cover_image_follows_the_catalog_rule_not_the_upload_order(
    api_client: TestClient,
    test_db_session: Session,
    reviewer: dict,
    sample_products: dict,
):
    product = sample_products["ram"]
    # Two images that are already stored, with higher positive sort orders. The
    # check constraint `ck_product_images_sort_order_nonnegative` rejects a
    # negative order, and `uq_product_images_order` forbids duplicates, so the
    # stored images take distinct positive values instead.
    for index, sort_order in ((1, 10), (2, 20)):
        test_db_session.add(
            ProductImage(
                product_id=product.id,
                image_url=f"/media/stored-{index}.webp",
                alt_text=f"Фото {index}",
                sort_order=sort_order,
            )
        )
    # The stored orders must be persisted before the cover is inserted, so that
    # both constraints are evaluated against the final values.
    test_db_session.flush()
    # Inserted last: only the catalog sort order (lowest first) can make it the cover.
    test_db_session.add(
        ProductImage(
            product_id=product.id,
            image_url="/media/cover-choice.webp",
            alt_text="Обложка",
            sort_order=0,
        )
    )
    test_db_session.flush()

    body = list_reviews(api_client, reviewer, page_size=50)
    item = next(item for item in body["items"] if item["product_id"] == product.id)
    assert item["product"]["cover_image_url"].endswith("/media/cover-choice.webp")
    assert item["product"]["cover_image_url"] == catalog_cover(api_client, product.slug)


def test_product_without_images_uses_the_catalog_placeholder(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    product = make_products(test_db_session, 1, prefix="noimg")[0]
    test_db_session.query(ProductImage).filter(
        ProductImage.product_id == product.id
    ).delete()
    test_db_session.flush()
    buy_products(test_db_session, account["id"], [product.id])
    add_review(test_db_session, account["id"], product.id, body="Без изображения")

    item = list_reviews(api_client, account)["items"][0]
    assert (
        item["product"]["cover_image_url"] == "/api/v1/assets/product-placeholder.jpg"
    )
    assert item["product"]["cover_image_url"] == catalog_cover(api_client, product.slug)


def test_store_reply_is_null_or_the_stored_text(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    products = make_products(test_db_session, 2, prefix="reply")
    buy_products(test_db_session, account["id"], [p.id for p in products])
    with_reply = add_review(
        test_db_session,
        account["id"],
        products[0].id,
        body="С ответом магазина",
        store_reply="Спасибо за отзыв!",
        created_at=BASE + timedelta(days=2),
    )
    without_reply = add_review(
        test_db_session,
        account["id"],
        products[1].id,
        body="Без ответа",
        created_at=BASE + timedelta(days=1),
    )

    items = {item["id"]: item for item in list_reviews(api_client, account)["items"]}
    assert items[with_reply.id]["store_reply"] == "Спасибо за отзыв!"
    assert items[without_reply.id]["store_reply"] is None


def test_reviews_of_multiple_products_carry_their_own_product(
    api_client: TestClient,
    test_db_session: Session,
    reviewer: dict,
    sample_products: dict,
):
    body = list_reviews(api_client, reviewer, page_size=50)
    by_review = {item["id"]: item for item in body["items"]}
    for key in ("cpu", "psu", "case"):
        product = sample_products[key]
        review = test_db_session.scalar(
            select(Review).where(
                Review.user_id == reviewer["id"], Review.product_id == product.id
            )
        )
        assert review is not None
        assert by_review[review.id]["product"]["slug"] == product.slug
        assert by_review[review.id]["product"]["name"] == product.name
        assert by_review[review.id]["product"]["category"] == (
            product.product_type.category.name
        )


def test_list_is_consistent_with_the_profile_counter(
    api_client: TestClient, reviewer: dict
):
    empty_account = create_account(api_client)
    for account, expected in ((reviewer, 8), (empty_account, 0)):
        profile = api_client.get("/api/v1/profile", headers=account["headers"])
        assert profile.status_code == 200, profile.text
        assert profile.json()["review_count"] == expected
        assert list_reviews(api_client, account, page_size=50)["total"] == expected


# ── Regressions of the existing public list and mutations ────────────────────


def test_public_listing_still_hides_unpublished_reviews(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    product = make_products(test_db_session, 1, prefix="hidden")[0]
    buy_products(test_db_session, account["id"], [product.id])
    add_review(
        test_db_session,
        account["id"],
        product.id,
        body="Скрытый от публики",
        published=False,
    )

    public = api_client.get(
        f"/api/v1/products/{product.id}/reviews", params={"page_size": 50}
    ).json()
    assert public["total"] == 0
    assert "Скрытый от публики" not in [item["body"] for item in public["items"]]

    own = list_reviews(api_client, account)
    assert "Скрытый от публики" in [item["body"] for item in own["items"]]


def test_existing_review_mutations_keep_working(
    api_client: TestClient, test_db_session: Session, sample_products: dict
):
    account = create_account(api_client)
    product = sample_products["cooling"]
    buy_products(test_db_session, account["id"], [product.id])

    created = api_client.post(
        f"/api/v1/products/{product.id}/reviews",
        headers=account["headers"],
        json={"rating": 5, "body": "Отличное охлаждение"},
    )
    assert created.status_code == 201, created.text
    review_id = created.json()["id"]
    assert review_id in [
        item["id"] for item in list_reviews(api_client, account)["items"]
    ]

    updated = api_client.patch(
        f"/api/v1/products/{product.id}/reviews",
        headers=account["headers"],
        json={"rating": 4, "body": "Обновлённый отзыв"},
    )
    assert updated.status_code == 200, updated.text
    listed = list_reviews(api_client, account)["items"][0]
    assert listed["rating"] == 4
    assert listed["body"] == "Обновлённый отзыв"

    assert (
        api_client.delete(
            f"/api/v1/products/{product.id}/reviews", headers=account["headers"]
        ).status_code
        == 204
    )
    assert list_reviews(api_client, account)["total"] == 0
