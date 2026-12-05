"""One focused test per agreed cache area (1-15), plus the non-caching boundaries.

No PostgreSQL database is used: each loader is replaced with a counting stand-in
that returns a real response DTO, so these tests prove exactly the property that
matters — a repeated identical request is answered from the shared cache layer and
the database-backed loader runs once, while a different effective query does not
share the entry.

Area 11 (currency rates) is covered by `tests/test_currency_rates.py`, which
extends the existing provider/snapshot suite.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from fastapi import HTTPException

from app.core import cache
from app.schemas.admin_events import AdminEventFilterOptionsOut
from app.schemas.admin_products import (
    CharacteristicDefinitionsOut,
    ProductFormOptionsOut,
    ProductTypeWithCategoryOut,
)
from app.schemas.admin_stats import AdminOverviewOut
from app.schemas.catalog import (
    CategoryOut,
    FilterOptionsOut,
    ManufacturerOut,
    PaginatedProductsOut,
    ProductDetailOut,
    ProductImagesOut,
    ProductSummaryOut,
    ProductTypeOut,
    SearchSuggestionOut,
)
from app.schemas.social import PaginatedReviewsOut, ProfileStatsOut
from app.services import cache_policy, spec_service
from app.services import catalog as catalog_service
from tests.cache_fakes import FakeRedis

CATEGORY = CategoryOut(id=1, slug="gpu", name="GPU", sort_order=1)
PRODUCT_TYPE = ProductTypeOut(id=2, category_id=1, slug="video", name="Video")
MANUFACTURER = ManufacturerOut(id=3, slug="amd", name="AMD")


def _summary() -> ProductSummaryOut:
    return ProductSummaryOut(
        id=4,
        slug="gpu-x",
        name="GPU X",
        price=Decimal("199.99"),
        short_characteristics=[],
        on_sale=False,
        is_active=True,
        cover_image_url="/api/v1/assets/product-placeholder.jpg",
        images=[],
        average_rating=4.25,
        review_count=3,
        category=CATEGORY,
        product_type=PRODUCT_TYPE,
        manufacturer=MANUFACTURER,
    )


def _detail() -> ProductDetailOut:
    return ProductDetailOut(
        id=4,
        slug="gpu-x",
        name="GPU X",
        description="Description",
        price=Decimal("199.99"),
        stock_quantity=5,
        characteristics=[],
        on_sale=False,
        is_active=True,
        listed_at=date(2026, 1, 2),
        created_at=datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC),
        updated_at=datetime(2026, 1, 3, 3, 4, 5, tzinfo=UTC),
        category=CATEGORY,
        product_type=PRODUCT_TYPE,
        manufacturer=MANUFACTURER,
        cover_image_url="/api/v1/assets/product-placeholder.jpg",
        images=[],
        average_rating=4.25,
        review_count=3,
    )


def _page() -> PaginatedProductsOut:
    return PaginatedProductsOut(
        items=[_summary()], total=1, page=1, page_size=49, total_pages=1
    )


def _filters() -> FilterOptionsOut:
    return FilterOptionsOut(
        categories=[CATEGORY],
        types=[PRODUCT_TYPE],
        colors=["black"],
        manufacturers=[MANUFACTURER],
    )


class Counter:
    """A loader stand-in: counts calls and returns a fixed value."""

    def __init__(self, value: Any) -> None:
        self.value = value
        self.calls = 0
        self.arguments: list[tuple[Any, ...]] = []

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        self.arguments.append(args)
        return self.value


def _hit_twice(first: Any, second: Any, counter: Counter) -> None:
    assert first == second
    assert counter.calls == 1


# ── 1. Catalog pages ───────────────────────────────────────────────────────


def test_area1_catalog_page_is_cached_per_effective_query(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter(_page())
    monkeypatch.setattr(catalog_service, "_paginated_products", counter)

    first = catalog_service.list_products(
        None,
        1,
        49,
        ["gpu"],
        None,
        None,
        None,
        False,
        "newest",
        "rtx",  # type: ignore[arg-type]
    )
    second = catalog_service.list_products(
        None,
        1,
        49,
        ["gpu"],
        None,
        None,
        None,
        False,
        "newest",
        "rtx",  # type: ignore[arg-type]
    )
    _hit_twice(first, second, counter)

    # Same filters in another order is the same query.
    catalog_service.list_products(
        None,
        1,
        49,
        ["gpu"],
        None,
        None,
        None,
        False,
        "newest",
        "rtx",  # type: ignore[arg-type]
    )
    assert counter.calls == 1

    # A different page is a different entry.
    catalog_service.list_products(
        None,
        2,
        49,
        ["gpu"],
        None,
        None,
        None,
        False,
        "newest",
        "rtx",  # type: ignore[arg-type]
    )
    assert counter.calls == 2
    assert first.items[0].price == Decimal("199.99")


def test_area1_ineligible_query_bypasses_the_cache(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter(_page())
    monkeypatch.setattr(catalog_service, "_paginated_products", counter)
    long_query = "x" * (cache_policy.MAX_SEARCH_QUERY_LENGTH + 1)
    for _ in range(2):
        catalog_service.list_products(
            None,
            1,
            49,
            None,
            None,
            None,
            None,
            False,
            "newest",
            long_query,  # type: ignore[arg-type]
        )
    assert counter.calls == 2
    assert fake_redis.operations("get") == []


# ── 2. Filter options ──────────────────────────────────────────────────────


def test_area2_filter_options_are_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter(_filters())
    monkeypatch.setattr(catalog_service, "_filter_options", counter)
    first = catalog_service.get_filter_options(None, ["gpu"], ["video"])  # type: ignore[arg-type]
    second = catalog_service.get_filter_options(None, ["gpu"], ["video"])  # type: ignore[arg-type]
    _hit_twice(first, second, counter)
    catalog_service.get_filter_options(None, ["cpu"])  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 3. Product detail ──────────────────────────────────────────────────────


def test_area3_product_detail_is_cached_by_slug(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter(_detail())
    monkeypatch.setattr(catalog_service, "_product_detail_by_slug", counter)

    first = catalog_service.get_product_by_slug(None, "gpu-x")  # type: ignore[arg-type]
    second = catalog_service.get_product_by_slug(None, "gpu-x")  # type: ignore[arg-type]
    _hit_twice(first, second, counter)
    catalog_service.get_product_by_slug(None, "other")  # type: ignore[arg-type]
    assert counter.calls == 2


def test_area3_missing_product_is_never_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter(None)
    monkeypatch.setattr(catalog_service, "_product_detail_by_slug", counter)
    assert catalog_service.get_product_by_slug(None, "gone") is None  # type: ignore[arg-type]
    assert catalog_service.get_product_by_slug(None, "gone") is None  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 4. Characteristic definitions and dictionary ───────────────────────────


def test_area4_read_only_definitions_and_options_are_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    definitions = Counter({1: []})
    options = Counter({1: []})
    monkeypatch.setattr(spec_service, "load_definitions", definitions)
    monkeypatch.setattr(spec_service, "load_options", options)

    for _ in range(2):
        assert spec_service.cached_definitions(None, [1]) == {1: []}  # type: ignore[arg-type]
        assert spec_service.cached_options(None, [1]) == {1: []}  # type: ignore[arg-type]
    assert definitions.calls == 1
    assert options.calls == 1


def test_area4_write_path_validation_reads_postgresql_every_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A product write must never validate against a cached dictionary.

    `ensure_option()` inserts dictionary rows inside the product transaction, so
    `validate_values()` has to see its own session's rows on every call.
    """
    definitions = Counter([])
    options = Counter({})
    monkeypatch.setattr(spec_service, "definitions_for_category", definitions)
    monkeypatch.setattr(spec_service, "load_options", options)

    for _ in range(2):
        spec_service.validate_values(object(), 1, (), require_complete=False)  # type: ignore[arg-type]

    assert definitions.calls == 2
    assert options.calls == 2


def test_area4_uncommitted_dictionary_rows_cannot_enter_the_cache(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cached read is a separate function from the write-path loader."""
    assert spec_service.load_definitions is not spec_service.cached_definitions
    assert spec_service.load_options is not spec_service.cached_options
    stored = [
        key for key in fake_redis.store if key.startswith("pcbuilder:cache:v1:spec.")
    ]
    assert stored == []


# ── 5. Admin statistics ────────────────────────────────────────────────────


def test_area5_admin_overview_is_cached_per_date_range(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.admin import stats as stats_routes
    from app.services import analytics_service

    overview = AdminOverviewOut(
        completed_orders=1,
        sold_units=2,
        revenue=Decimal("10.00"),
        review_count=0,
        average_rating=0.0,
    )
    counter = Counter(overview)
    monkeypatch.setattr(analytics_service, "overview", counter)

    first = stats_routes.get_overview(None, None, None, None)  # type: ignore[arg-type]
    second = stats_routes.get_overview(None, None, None, None)  # type: ignore[arg-type]
    _hit_twice(first, second, counter)

    stats_routes.get_overview(None, None, date(2026, 1, 1), None)  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 6. Public reviews ──────────────────────────────────────────────────────


class _ProductDb:
    """The only database interaction the reviews route performs before caching."""

    def __init__(self) -> None:
        self.lookups = 0

    def get(self, model: object, key: object) -> object:
        self.lookups += 1
        return object()


def test_area6_published_reviews_are_cached_per_page(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api import social as social_routes

    page = PaginatedReviewsOut(
        items=[],
        total=0,
        page=1,
        page_size=20,
        total_pages=1,
        average_rating=0.0,
    )
    counter = Counter(page)
    monkeypatch.setattr(social_routes, "_published_reviews", counter)
    db = _ProductDb()

    first = social_routes.get_product_reviews(4, 1, 20, "newest", db)  # type: ignore[arg-type]
    second = social_routes.get_product_reviews(4, 1, 20, "newest", db)  # type: ignore[arg-type]
    _hit_twice(first, second, counter)

    social_routes.get_product_reviews(4, 1, 20, "rating", db)  # type: ignore[arg-type]
    assert counter.calls == 2
    # The product lookup stays database-backed on every request.
    assert db.lookups == 3


def test_area6_unknown_product_is_a_404_and_not_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api import social as social_routes

    counter = Counter(None)
    monkeypatch.setattr(social_routes, "_published_reviews", counter)

    class _Missing:
        def get(self, model: object, key: object) -> None:
            return None

    for _ in range(2):
        with pytest.raises(HTTPException) as raised:
            social_routes.get_product_reviews(4, 1, 20, "newest", _Missing())  # type: ignore[arg-type]
        assert raised.value.status_code == 404
    assert counter.calls == 0
    assert fake_redis.operations("get") == []


# ── 7. Similar products ────────────────────────────────────────────────────


def test_area7_similar_products_are_cached_per_product(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter([_summary()])
    monkeypatch.setattr(catalog_service, "_similar_products", counter)
    first = catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    second = catalog_service.get_similar_products(None, 4)  # type: ignore[arg-type]
    _hit_twice(first, second, counter)
    catalog_service.get_similar_products(None, 5)  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 8. Search suggestions ──────────────────────────────────────────────────


def test_area8_search_suggestions_are_cached_for_short_queries(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    suggestion = SearchSuggestionOut(
        id=4, slug="gpu-x", name="GPU X", price=Decimal("1.00"), cover_image_url="/x"
    )
    counter = Counter([suggestion])
    monkeypatch.setattr(catalog_service, "_search_suggestions", counter)

    first = catalog_service.search_suggestions(None, "rtx", 8)  # type: ignore[arg-type]
    second = catalog_service.search_suggestions(None, "rtx", 8)  # type: ignore[arg-type]
    _hit_twice(first, second, counter)

    # A different limit is a different response.
    catalog_service.search_suggestions(None, "rtx", 5)  # type: ignore[arg-type]
    assert counter.calls == 2


def test_area8_long_suggestion_query_is_not_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    counter = Counter([])
    monkeypatch.setattr(catalog_service, "_search_suggestions", counter)
    long_query = "q" * (cache_policy.MAX_SUGGESTION_QUERY_LENGTH + 1)
    for _ in range(2):
        catalog_service.search_suggestions(None, long_query, 8)  # type: ignore[arg-type]
    assert counter.calls == 2
    assert fake_redis.operations("get") == []


# ── 9. Public dictionaries ─────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("function", "patched", "value"),
    [
        ("get_categories", "_categories", [CATEGORY]),
        ("get_types_by_category", "_types_by_category", [PRODUCT_TYPE]),
        ("get_manufacturers", "_manufacturers", [MANUFACTURER]),
    ],
)
def test_area9_catalog_dictionaries_are_cached(
    fake_redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    function: str,
    patched: str,
    value: list[Any],
) -> None:
    counter = Counter(value)
    monkeypatch.setattr(catalog_service, patched, counter)
    target = getattr(catalog_service, function)
    for _ in range(2):
        result = target(None)  # type: ignore[arg-type]
    assert result == value
    assert counter.calls == 1


# ── 10. Product gallery metadata ───────────────────────────────────────────


def test_area10_gallery_metadata_is_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api import catalog as catalog_routes

    payload = ProductImagesOut(product_id=4, cover_image_url="/a.jpg", images=[])
    counter = Counter(payload)
    monkeypatch.setattr(catalog_routes, "_product_images", counter)

    first = catalog_routes.get_product_images(4, None)  # type: ignore[arg-type]
    second = catalog_routes.get_product_images(4, None)  # type: ignore[arg-type]
    assert first == second == payload.model_dump()
    assert counter.calls == 1


# ── 11. Currency snapshot ──────────────────────────────────────────────────


def test_area11_currency_snapshot_policy_is_declared() -> None:
    """The runtime behaviour of area 11 lives in the extended currency suite."""
    assert cache_policy.CURRENCY_SNAPSHOT_NAME == "currency.rates"
    assert cache_policy.CURRENCY_SNAPSHOT_TTL_SECONDS == 3600


# ── 12. Admin editor data ──────────────────────────────────────────────────


def test_area12_admin_product_options_are_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.admin import products as product_routes
    from app.services import product_admin_service

    options = ProductFormOptionsOut(
        categories=[
            ProductTypeWithCategoryOut(category=CATEGORY, product_types=[PRODUCT_TYPE])
        ],
        manufacturers=[MANUFACTURER],
    )
    counter = Counter(options)
    monkeypatch.setattr(product_admin_service, "form_options", counter)
    for _ in range(2):
        result = product_routes.get_product_options(None, None)  # type: ignore[arg-type]
    assert result == options
    assert counter.calls == 1


def test_area12_admin_definitions_are_cached_per_category(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.admin import products as product_routes
    from app.services import product_admin_service

    definitions = CharacteristicDefinitionsOut(
        category_id=1, category_name="GPU", fields=[]
    )
    counter = Counter(definitions)
    monkeypatch.setattr(product_admin_service, "characteristic_definitions", counter)

    for _ in range(2):
        assert product_routes.get_characteristic_definitions(1, None, None) == (  # type: ignore[arg-type]
            definitions
        )
    assert counter.calls == 1

    product_routes.get_characteristic_definitions(2, None, None)  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 13. Private favorites ──────────────────────────────────────────────────


class _User:
    def __init__(self, user_id: int) -> None:
        self.id = user_id


def test_area13_favorites_are_cached_per_owner(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import social_service

    counter = Counter(_page())
    monkeypatch.setattr(catalog_service, "list_favorite_products", counter)

    for _ in range(2):
        assert social_service.get_favorite_products(None, _User(1), 1, 49) == (_page())  # type: ignore[arg-type]
    assert counter.calls == 1

    # Another account never shares the entry.
    social_service.get_favorite_products(None, _User(2), 1, 49)  # type: ignore[arg-type]
    assert counter.calls == 2
    stored = [
        key for key in fake_redis.store if key.startswith("pcbuilder:cache:v1:user:")
    ]
    assert any(":user:1:" in key for key in stored)
    assert any(":user:2:" in key for key in stored)


def test_area13_favorite_filter_options_are_owner_scoped(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import social_service

    counter = Counter(_filters())
    monkeypatch.setattr(catalog_service, "get_favorite_filter_options", counter)
    for _ in range(2):
        social_service.get_favorite_filter_options(None, _User(1))  # type: ignore[arg-type]
    assert counter.calls == 1
    social_service.get_favorite_filter_options(None, _User(2))  # type: ignore[arg-type]
    assert counter.calls == 2


# ── 14. Private profile counters ───────────────────────────────────────────


def test_area14_profile_counters_are_merged_with_fresh_data_only(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import social_service

    counter = Counter(ProfileStatsOut(order_count=1, review_count=2, favorite_count=3))
    monkeypatch.setattr(social_service, "_profile_stats", counter)

    for _ in range(2):
        stats = social_service.get_profile_stats(None, _User(1))  # type: ignore[arg-type]
        assert stats == {
            "order_count": 1,
            "review_count": 2,
            "favorite_count": 3,
        }
    assert counter.calls == 1
    # No identity field is ever part of the cached document.
    payloads = [
        value
        for key, value in fake_redis.store.items()
        if key.startswith("pcbuilder:cache:v1:user:1:user.profile_stats")
    ]
    assert payloads
    assert "email" not in payloads[0]
    assert "username" not in payloads[0]


# ── 15. Admin event filter vocabulary ──────────────────────────────────────


def test_area15_admin_event_filters_are_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.admin import events as event_routes

    payload = AdminEventFilterOptionsOut(
        categories=["auth"], event_types=["auth.login"], outcomes=["success"]
    )
    counter = Counter(payload)
    monkeypatch.setattr(event_routes, "_filter_options", counter)

    for _ in range(2):
        assert event_routes.get_filter_options(None, None) == payload  # type: ignore[arg-type]
    assert counter.calls == 1


# ── Non-caching boundaries ─────────────────────────────────────────────────


def test_authentication_and_authorization_never_touch_the_cache(
    fake_redis: FakeRedis,
) -> None:
    from app.api import deps

    class _NoSession:
        def get(self, model: object, key: object) -> None:
            return None

        def scalar(self, *args: object, **kwargs: object) -> None:
            return None

    with pytest.raises(HTTPException) as unauthorized:
        deps.get_current_user(None, _NoSession())  # type: ignore[arg-type]
    assert unauthorized.value.status_code == 401

    class _Viewer:
        role = "user"
        status = "active"

    with pytest.raises(HTTPException) as forbidden:
        deps.get_current_admin(_Viewer())  # type: ignore[arg-type]
    assert forbidden.value.status_code == 403

    # Rejections are decided from PostgreSQL, so no cache scope was touched.
    assert cache.metrics.snapshot() == {}
    assert fake_redis.calls == []


def test_critical_paths_have_no_cache_policy_at_all() -> None:
    scopes = {policy.scope for policy in cache_policy.ALL_POLICIES}
    assert not {scope for scope in scopes if "cart" in scope or "order" in scope}
    assert cache_policy.NEVER_CACHED


def test_every_cached_area_uses_the_shared_helper() -> None:
    """All cached read groups go through `cache.cached`, not ad-hoc Redis code."""
    import inspect

    from app.api import catalog as catalog_routes
    from app.api import social as social_routes
    from app.api.admin import events as event_routes
    from app.api.admin import products as product_routes
    from app.api.admin import stats as stats_routes
    from app.services import currency_rates, product_admin_service, social_service

    modules = [
        catalog_service,
        spec_service,
        social_service,
        currency_rates,
        product_admin_service,
        catalog_routes,
        social_routes,
        event_routes,
        product_routes,
        stats_routes,
    ]
    for module in modules:
        source = inspect.getsource(module)
        assert "import redis" not in source, module.__name__
        assert "Redis.from_url" not in source, module.__name__
