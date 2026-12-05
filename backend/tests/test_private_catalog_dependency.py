"""Private favorites/profile caches depend on the public catalog generation (P2 finding).

A favorite page, the favorites filter options and the profile counters are all
derived from public product rows. Before this fix their cache keys carried only the
owner id and the private generation, so an administrative product change (price,
characteristics, deactivation) or a published review/rating change left them
stale for up to 60 seconds even though the public catalog generation had advanced.

No PostgreSQL database is used: the loaders are controlled stand-ins that return
real response DTOs, and the invalidations are published through the real
`cache_invalidation` helpers with a `FakeSession` transaction stack.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from app.core import cache
from app.schemas.catalog import (
    CategoryOut,
    FilterOptionsOut,
    ManufacturerOut,
    PaginatedProductsOut,
    ProductSummaryOut,
    ProductTypeOut,
)
from app.schemas.social import ProfileStatsOut
from app.services import cache_invalidation, cache_policy, social_service
from app.services import catalog as catalog_service
from tests.cache_fakes import FakeRedis, FakeSession, connection_error

CATEGORY = CategoryOut(id=1, slug="gpu", name="GPU", sort_order=1)
PRODUCT_TYPE = ProductTypeOut(id=2, category_id=1, slug="video", name="Video")
MANUFACTURER = ManufacturerOut(id=3, slug="amd", name="AMD")


class User:
    """Stand-in for the authenticated account object (`id` is all the code reads)."""

    def __init__(self, user_id: int) -> None:
        self.id = user_id


def _summary(
    slug: str, *, product_id: int, price: str = "199.99", rating: float = 4.25
) -> ProductSummaryOut:
    return ProductSummaryOut(
        id=product_id,
        slug=slug,
        name=slug.upper(),
        price=Decimal(price),
        short_characteristics=[],
        on_sale=False,
        is_active=True,
        cover_image_url="/api/v1/assets/product-placeholder.jpg",
        images=[],
        average_rating=rating,
        review_count=3,
        category=CATEGORY,
        product_type=PRODUCT_TYPE,
        manufacturer=MANUFACTURER,
    )


def _page(items: list[ProductSummaryOut]) -> PaginatedProductsOut:
    return PaginatedProductsOut(
        items=items, total=len(items), page=1, page_size=49, total_pages=1
    )


def _filters() -> FilterOptionsOut:
    return FilterOptionsOut(
        categories=[CATEGORY],
        types=[PRODUCT_TYPE],
        colors=["black"],
        manufacturers=[MANUFACTURER],
    )


class Loader:
    """Controlled loader: counts calls and can change its answer or mutate Redis."""

    def __init__(self, value: Any) -> None:
        self.value = value
        self.calls = 0
        self.on_call: Any = None

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        if self.on_call is not None:
            self.on_call()
        return self.value


def _commit_catalog_change(fake_redis: FakeRedis) -> str:
    """Publish a real `catalog_changed()` invalidation through a committed session."""
    before = fake_redis.store.get(
        cache.generation_key(cache_policy.CATALOG_PRODUCTS.scope)
    )
    session = FakeSession()
    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]
    after = fake_redis.store.get(
        cache.generation_key(cache_policy.CATALOG_PRODUCTS.scope)
    )
    assert after is not None and after != before
    return after


def _private_data_keys(fake_redis: FakeRedis, user_id: int, scope: str) -> list[str]:
    prefix = f"pcbuilder:cache:v1:user:{user_id}:{scope}:"
    return [key for key in fake_redis.store if key.startswith(prefix)]


def _favorite_pages(monkeypatch: pytest.MonkeyPatch, loader: Loader) -> None:
    monkeypatch.setattr(catalog_service, "list_favorite_products", loader)


# ── Baseline behaviour that must survive the fix ───────────────────────────


def test_user_favorites_are_cached_on_repeated_requests(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    first = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]
    second = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 1
    assert first == second
    assert _private_data_keys(fake_redis, 1, "user.favorites")


def test_one_user_never_receives_another_users_favorites(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)

    social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]
    loader.value = _page([_summary("cpu-y", product_id=9)])
    second_user = social_service.get_favorite_products(None, User(2), 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert [item.slug for item in second_user.items] == ["cpu-y"]
    assert _private_data_keys(fake_redis, 1, "user.favorites")
    assert _private_data_keys(fake_redis, 2, "user.favorites")


def test_an_unrelated_users_private_mutation_keeps_another_users_entry(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)
    social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]

    session = FakeSession()
    cache_invalidation.favorites_changed(session, 2)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]

    social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]
    assert loader.calls == 1, "another account's private mutation must not evict user 1"


# ── F1: catalog dependency ─────────────────────────────────────────────────


def test_product_update_invalidates_a_cached_favorite_presentation(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4, price="199.99")]))
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    _commit_catalog_change(fake_redis)
    loader.value = _page([_summary("gpu-x", product_id=4, price="149.99")])

    refreshed = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert refreshed.items[0].price == Decimal("149.99")


def test_deactivating_a_favorited_product_removes_it_from_the_next_page(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(
        _page([_summary("gpu-x", product_id=4), _summary("cpu-y", product_id=9)])
    )
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    # Deactivation removes the product from the active-only favorites statement.
    _commit_catalog_change(fake_redis)
    loader.value = _page([_summary("cpu-y", product_id=9)])

    refreshed = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert [item.slug for item in refreshed.items] == ["cpu-y"]


def test_favorite_filter_options_refresh_after_a_catalog_change(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_filters())
    monkeypatch.setattr(catalog_service, "get_favorite_filter_options", loader)
    user = User(1)

    social_service.get_favorite_filter_options(None, user)  # type: ignore[arg-type]
    assert loader.calls == 1

    _commit_catalog_change(fake_redis)
    loader.value = FilterOptionsOut(
        categories=[], types=[], colors=[], manufacturers=[]
    )
    refreshed = social_service.get_favorite_filter_options(None, user)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert refreshed.categories == []


def test_favorite_count_refreshes_after_a_product_deactivation(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(ProfileStatsOut(order_count=1, review_count=2, favorite_count=3))
    monkeypatch.setattr(social_service, "_profile_stats", loader)
    user = User(1)

    assert social_service.get_profile_stats(None, user)["favorite_count"] == 3  # type: ignore[arg-type]

    # The counter only counts active products, so deactivation changes it.
    _commit_catalog_change(fake_redis)
    loader.value = ProfileStatsOut(order_count=1, review_count=2, favorite_count=2)

    assert social_service.get_profile_stats(None, user)["favorite_count"] == 2  # type: ignore[arg-type]
    assert loader.calls == 2


def test_a_published_rating_change_refreshes_the_favorite_summary(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4, rating=4.25)]))
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    # A moderation/published-review change advances the public catalog generation.
    session = FakeSession()
    cache_invalidation.reviews_changed(session, author_id=7)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]
    loader.value = _page([_summary("gpu-x", product_id=4, rating=4.75)])

    refreshed = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert refreshed.items[0].average_rating == 4.75


def test_a_catalog_generation_read_before_the_loader_cannot_become_current(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mutation committed while the private loader runs must orphan its result."""
    loader = Loader(_page([_summary("gpu-x", product_id=4, price="199.99")]))
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    loader.on_call = lambda: cache.advance_generation(
        cache_policy.CATALOG_PRODUCTS.scope
    )
    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    loader.on_call = None
    loader.value = _page([_summary("gpu-x", product_id=4, price="149.99")])
    after = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2, "the entry published under the old generation is orphaned"
    assert after.items[0].price == Decimal("149.99")


def test_redis_failure_still_serves_the_postgresql_loader(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)
    fake_redis.fail_with(connection_error())
    user = User(1)

    first = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]
    second = social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert first == second


def test_private_keys_carry_the_public_generation(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The dependency is part of the digest, so a bump makes the old key unreachable."""
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)
    user = User(1)

    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]
    first_keys = set(_private_data_keys(fake_redis, 1, "user.favorites"))

    _commit_catalog_change(fake_redis)
    social_service.get_favorite_products(None, user, 1, 49)  # type: ignore[arg-type]
    all_keys = set(_private_data_keys(fake_redis, 1, "user.favorites"))

    assert first_keys
    assert all_keys - first_keys, "a new catalog generation must produce a new key"
    # The owner scope is unchanged: both entries stay inside user 1's namespace.
    assert all(
        key.startswith("pcbuilder:cache:v1:user:1:user.favorites:") for key in all_keys
    )


def test_missing_public_generation_bypasses_the_private_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When the catalog generation cannot be read, PostgreSQL answers directly."""
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))
    _favorite_pages(monkeypatch, loader)
    monkeypatch.setattr(cache, "current_generation", lambda *args, **kwargs: None)

    first = social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]
    second = social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]

    assert loader.calls == 2
    assert first == second


def test_private_entries_stay_inside_the_owner_scope_after_the_fix(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    loader = Loader(ProfileStatsOut(order_count=0, review_count=0, favorite_count=1))
    monkeypatch.setattr(social_service, "_profile_stats", loader)

    social_service.get_profile_stats(None, User(5))  # type: ignore[arg-type]
    social_service.get_profile_stats(None, User(6))  # type: ignore[arg-type]

    assert loader.calls == 2
    for user_id in (5, 6):
        keys = _private_data_keys(fake_redis, user_id, "user.profile_stats")
        assert keys, f"user {user_id} must have its own entry"
        assert all(f":user:{user_id}:" in key for key in keys)
    # The cached document still holds counters only.
    payloads = [
        value
        for key, value in fake_redis.store.items()
        if "user.profile_stats" in key and not key.startswith("pcbuilder:cache:v1:gen:")
    ]
    assert payloads
    for payload in payloads:
        assert "email" not in payload
        assert "username" not in payload
        assert "created_at" not in payload


def test_the_public_generation_is_read_before_the_loader(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ordering proof: the generation read must precede the database read."""
    events: list[str] = []
    loader = Loader(_page([_summary("gpu-x", product_id=4)]))

    def counting_loader(*args: Any, **kwargs: Any) -> Any:
        events.append("loader")
        return loader(*args, **kwargs)

    _favorite_pages(monkeypatch, counting_loader)
    real_current = cache.current_generation

    def tracing_current(scope: str, user_id: int | None = None) -> str | None:
        if scope == cache_policy.CATALOG_PRODUCTS.scope:
            events.append("catalog_generation")
        return real_current(scope, user_id)

    monkeypatch.setattr(cache, "current_generation", tracing_current)
    social_service.get_favorite_products(None, User(1), 1, 49)  # type: ignore[arg-type]

    assert events.index("catalog_generation") < events.index("loader")


def test_catalog_dependency_parameter_is_declared_once() -> None:
    assert cache_policy.CATALOG_DEPENDENCY_PARAMETER == "catalog_generation"
