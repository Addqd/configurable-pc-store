"""Similar-product summaries must follow public review/rating changes (P2 defect A).

`catalog._similar_products()` builds `ProductSummaryOut` values whose
`average_rating` and `review_count` come from `_ratings()`, and the whole list is
cached under `CATALOG_SIMILAR` for 300 seconds. `reviews_changed()` and the review
branch of `user_deleted()` advanced every other rating-dependent public group but
not this one, so a published review or a moderation change left stale ratings in
the recommendations for up to five minutes.

No PostgreSQL database is used: the loader is a controlled stand-in returning real
response DTOs, and invalidations are published through the real
`cache_invalidation` helpers on a `FakeSession` transaction stack.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from app.core import cache
from app.schemas.catalog import (
    CategoryOut,
    ManufacturerOut,
    ProductSummaryOut,
    ProductTypeOut,
)
from app.services import cache_invalidation, cache_policy
from app.services import catalog as catalog_service
from tests.cache_fakes import FakeRedis, FakeSession

CATEGORY = CategoryOut(id=1, slug="gpu", name="GPU", sort_order=1)
PRODUCT_TYPE = ProductTypeOut(id=2, category_id=1, slug="video", name="Video")
MANUFACTURER = ManufacturerOut(id=3, slug="amd", name="AMD")


def _summary(*, product_id: int = 4, rating: float = 4.25, count: int = 3):
    return ProductSummaryOut(
        id=product_id,
        slug="gpu-neighbour",
        name="GPU NEIGHBOUR",
        price=Decimal("199.99"),
        short_characteristics=[],
        on_sale=False,
        is_active=True,
        cover_image_url="/api/v1/assets/product-placeholder.jpg",
        images=[],
        average_rating=rating,
        review_count=count,
        category=CATEGORY,
        product_type=PRODUCT_TYPE,
        manufacturer=MANUFACTURER,
    )


class Loader:
    """Controlled similar-products loader returning real response models."""

    def __init__(self, value: list[ProductSummaryOut]) -> None:
        self.value = value
        self.calls = 0

    def __call__(self, *args: Any, **kwargs: Any) -> list[ProductSummaryOut]:
        self.calls += 1
        return self.value


def _similar_generation(fake_redis: FakeRedis) -> str | None:
    return fake_redis.store.get(
        cache.generation_key(cache_policy.CATALOG_SIMILAR.scope)
    )


def _warm(monkeypatch: pytest.MonkeyPatch, loader: Loader) -> None:
    monkeypatch.setattr(catalog_service, "_similar_products", loader)


# ── Baseline caching behaviour ─────────────────────────────────────────────


def test_similar_products_are_cached_on_repeated_requests(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary()])
    _warm(monkeypatch, loader)

    first = catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    second = catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]

    assert loader.calls == 1
    assert first == second
    assert first is not None and first[0].average_rating == 4.25


# ── The defect ─────────────────────────────────────────────────────────────


def test_a_committed_review_change_invalidates_the_similar_generation(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary(rating=4.25, count=3)])
    _warm(monkeypatch, loader)
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    before = _similar_generation(fake_redis)

    session = FakeSession()
    cache_invalidation.reviews_changed(session, author_id=7)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]

    after = _similar_generation(fake_redis)
    assert after is not None
    assert after != before, "a public review change must advance CATALOG_SIMILAR"


def test_a_recomputed_similar_list_returns_the_new_rating_and_count(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary(rating=4.25, count=3)])
    _warm(monkeypatch, loader)
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    assert loader.calls == 1

    # A review is published (or moderated): ratings move.
    session = FakeSession()
    cache_invalidation.reviews_changed(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]
    loader.value = [_summary(rating=4.75, count=4)]

    refreshed = catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]

    assert loader.calls == 2, "the previous entry must not be served any more"
    assert refreshed is not None
    assert refreshed[0].average_rating == 4.75
    assert refreshed[0].review_count == 4


def test_a_rolled_back_review_change_keeps_the_cached_similar_list(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary(rating=4.25, count=3)])
    _warm(monkeypatch, loader)
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    before = _similar_generation(fake_redis)

    session = FakeSession()
    cache_invalidation.reviews_changed(session, author_id=7)  # type: ignore[arg-type]
    session.rollback_outer()  # type: ignore[arg-type]

    assert _similar_generation(fake_redis) == before
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    assert loader.calls == 1


def test_account_deletion_with_reviews_invalidates_similar_products(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary()])
    _warm(monkeypatch, loader)
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    before = _similar_generation(fake_redis)

    session = FakeSession()
    cache_invalidation.user_deleted(  # type: ignore[arg-type]
        session, 9, reviewed_products=[11, 12]
    )
    session.commit_outer()  # type: ignore[arg-type]

    after = _similar_generation(fake_redis)
    assert after is not None and after != before


def test_account_deletion_without_reviews_keeps_similar_products(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader([_summary()])
    _warm(monkeypatch, loader)
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    before = _similar_generation(fake_redis)

    session = FakeSession()
    cache_invalidation.user_deleted(  # type: ignore[arg-type]
        session, 9, favorited_products=[11]
    )
    session.commit_outer()  # type: ignore[arg-type]

    assert _similar_generation(fake_redis) == before
    catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    assert loader.calls == 1, "no unnecessary invalidation for a reviewless account"


# ── Preserved behaviour ────────────────────────────────────────────────────


def test_the_existing_review_invalidations_are_preserved() -> None:
    session = FakeSession()
    cache_invalidation.reviews_changed(session, author_id=7)  # type: ignore[arg-type]
    targets = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]

    assert cache_invalidation.CacheTarget(cache_policy.REVIEWS_PUBLIC.scope) in targets
    assert cache_invalidation.CacheTarget(cache_policy.PRODUCT_DETAIL.scope) in targets
    assert (
        cache_invalidation.CacheTarget(cache_policy.CATALOG_PRODUCTS.scope) in targets
    )
    assert cache_invalidation.CacheTarget(cache_policy.ADMIN_STATS.scope) in targets
    assert (
        cache_invalidation.CacheTarget(cache_policy.USER_PROFILE_STATS.scope, 7)
        in targets
    )
    assert cache_invalidation.CacheTarget(cache_policy.CATALOG_SIMILAR.scope) in targets


def test_an_unpublished_review_change_keeps_public_reviews_out_of_the_groups() -> None:
    session = FakeSession()
    cache_invalidation.reviews_changed(  # type: ignore[arg-type]
        session, public=False
    )
    targets = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert (
        cache_invalidation.CacheTarget(cache_policy.REVIEWS_PUBLIC.scope) not in targets
    )


def test_user_deletion_without_reviews_still_invalidates_the_public_groups() -> None:
    session = FakeSession()
    cache_invalidation.user_deleted(session, 9)  # type: ignore[arg-type]
    targets = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert cache_invalidation.CacheTarget(cache_policy.ADMIN_STATS.scope) in targets
    assert (
        cache_invalidation.CacheTarget(cache_policy.USER_FAVORITES.scope, 9) in targets
    )
    assert (
        cache_invalidation.CacheTarget(cache_policy.CATALOG_SIMILAR.scope)
        not in targets
    )


def test_the_catalog_page_group_is_unaffected_by_a_similar_only_change() -> None:
    """A similar-products invalidation never widens into the private groups."""
    session = FakeSession()
    cache_invalidation.reviews_changed(session)  # type: ignore[arg-type]
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert cache_policy.CATALOG_SIMILAR.scope in scopes
    assert cache_policy.USER_FAVORITES.scope not in scopes
