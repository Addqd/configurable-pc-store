"""DB-free unit tests for the shared cache layer (`app.core.cache`).

Every test here uses the in-memory `FakeRedis` double, a controlled clock and a
mocked loader. No PostgreSQL database and no real Redis is touched, so these tests
run in any environment.
"""

from __future__ import annotations

import threading
import time
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from pydantic import BaseModel, TypeAdapter

from app.core import cache
from app.schemas.catalog import CategoryOut, PaginatedProductsOut, ProductSummaryOut
from tests.cache_fakes import (
    FakeRedis,
    connection_error,
    timeout_error,
)


class Inner(BaseModel):
    code: str
    amount: Decimal


class Payload(BaseModel):
    """A response-shaped model: Decimal, date, datetime and a nested DTO."""

    price: Decimal
    released: date
    updated_at: datetime
    inner: Inner
    optional: str | None = None


PAYLOAD_ADAPTER: TypeAdapter[Payload] = TypeAdapter(Payload)


def _payload(**overrides: object) -> Payload:
    base = {
        "price": Decimal("199.99"),
        "released": date(2026, 11, 26),
        "updated_at": datetime(2026, 11, 26, 10, 30, 15, 123456, tzinfo=UTC),
        "inner": Inner(code="AM5", amount=Decimal("0.10")),
        "optional": None,
    }
    base.update(overrides)
    return Payload(**base)


class Loader:
    """Counts executions and can be told to fail or to run slowly."""

    def __init__(
        self, value: object = None, *, effect: Exception | None = None
    ) -> None:
        self.calls = 0
        self.value = value if value is not None else _payload()
        self.effect = effect
        self.on_call: object = None

    def __call__(self) -> object:
        self.calls += 1
        if self.on_call is not None:
            self.on_call()  # type: ignore[operator]
        if self.effect is not None:
            raise self.effect
        return self.value


def _read(scope: str = "test.scope", parameters: dict | None = None, **kwargs: object):
    return cache.cached(
        scope=scope,
        parameters=parameters if parameters is not None else {"page": 1},
        ttl=kwargs.pop("ttl", 60),  # type: ignore[arg-type]
        adapter=PAYLOAD_ADAPTER,
        loader=kwargs.pop("loader"),  # type: ignore[arg-type]
        **kwargs,
    )


# ── 1. MISS then HIT ────────────────────────────────────────────────────────


def test_first_request_misses_and_second_request_hits(fake_redis: FakeRedis) -> None:
    loader = Loader()

    first = _read(loader=loader)
    second = _read(loader=loader)

    assert loader.calls == 1
    assert first == second == _payload()
    counters = cache.metrics.snapshot()["test.scope"]
    assert counters["misses"] >= 1
    assert counters["hits"] >= 1
    assert counters["writes"] >= 1


def test_hit_preserves_decimal_date_datetime_and_nested_dto(
    fake_redis: FakeRedis,
) -> None:
    loader = Loader()
    _read(loader=loader)

    cached_value = _read(loader=loader)

    assert loader.calls == 1
    assert isinstance(cached_value.price, Decimal)
    # Decimal precision survives: JSON keeps the exact normalized text.
    assert str(cached_value.price) == "199.99"
    assert cached_value.released == date(2026, 11, 26)
    assert cached_value.updated_at == datetime(
        2026, 11, 26, 10, 30, 15, 123456, tzinfo=UTC
    )
    assert cached_value.inner == Inner(code="AM5", amount=Decimal("0.10"))
    assert cached_value.optional is None


def test_real_catalog_dto_round_trips_through_the_cache(fake_redis: FakeRedis) -> None:
    page = PaginatedProductsOut(
        items=[
            ProductSummaryOut(
                id=1,
                slug="gpu",
                name="GPU",
                price=Decimal("1299.90"),
                short_characteristics=[],
                on_sale=True,
                is_active=True,
                cover_image_url="/api/v1/assets/product-placeholder.jpg",
                images=[],
                average_rating=4.5,
                review_count=2,
                category=CategoryOut(id=1, slug="gpu", name="GPU", sort_order=1),
                product_type={"id": 1, "category_id": 1, "slug": "gpu", "name": "GPU"},  # type: ignore[arg-type]
                manufacturer={"id": 1, "slug": "amd", "name": "AMD"},  # type: ignore[arg-type]
            )
        ],
        total=1,
        page=1,
        page_size=49,
        total_pages=1,
    )
    adapter: TypeAdapter[PaginatedProductsOut] = TypeAdapter(PaginatedProductsOut)
    loader = Loader(value=page)
    for _ in range(2):
        result = cache.cached(
            scope="catalog.products",
            parameters={"page": 1},
            ttl=60,
            adapter=adapter,
            loader=loader,  # type: ignore[arg-type]
        )
    assert loader.calls == 1
    assert result.items[0].price == Decimal("1299.90")
    assert isinstance(result, PaginatedProductsOut)


# ── 2. TTL ──────────────────────────────────────────────────────────────────


def test_entry_expires_after_its_ttl_and_is_repopulated(fake_redis: FakeRedis) -> None:
    loader = Loader()
    _read(ttl=60, loader=loader)
    _read(ttl=60, loader=loader)
    assert loader.calls == 1

    fake_redis.clock.advance(61)

    _read(ttl=60, loader=loader)
    assert loader.calls == 2


def test_generation_outlives_every_policy_ttl() -> None:
    from app.services import cache_policy

    longest = max(policy.ttl for policy in cache_policy.ALL_POLICIES)
    assert cache.GENERATION_TTL_SECONDS > longest


# ── 3./4. Key canonicalisation ──────────────────────────────────────────────


def test_equivalent_unordered_filter_selections_share_one_key() -> None:
    from app.services import cache_policy

    first = cache_policy.catalog_list_parameters(
        page=1,
        page_size=49,
        categories=["gpu", "cpu"],
        types=["a", "b", "a"],
        manufacturers=None,
        colors=["black", "white"],
        sale_only=False,
        sort="newest",
        q=" rtx  ",
    )
    second = cache_policy.catalog_list_parameters(
        page=1,
        page_size=49,
        categories=["cpu", "gpu"],
        types=["b", "a"],
        manufacturers=None,
        colors=["white", "black"],
        sale_only=False,
        sort="newest",
        q="rtx",
    )
    assert cache.parameters_digest(first) == cache.parameters_digest(second)


def test_different_page_search_sort_or_date_produce_different_keys() -> None:
    from app.services import cache_policy

    base = cache_policy.catalog_list_parameters(
        page=1,
        page_size=49,
        categories=["gpu"],
        types=None,
        manufacturers=None,
        colors=None,
        sale_only=False,
        sort="newest",
        q="rtx",
    )
    variants = [
        {**base, "page": 2},
        {**base, "page_size": 20},
        {**base, "q": "gtx"},
        {**base, "sort": "price_asc"},
        {**base, "sale_only": True},
        {**base, "categories": ["cpu"]},
    ]
    digests = {cache.parameters_digest(base)} | {
        cache.parameters_digest(variant) for variant in variants
    }
    assert len(digests) == len(variants) + 1

    stats_one = cache_policy.stats_parameters(
        view="overview", date_from=date(2026, 1, 1), date_to=None
    )
    stats_two = cache_policy.stats_parameters(
        view="overview", date_from=date(2026, 1, 1), date_to=date(2026, 2, 1)
    )
    assert cache.parameters_digest(stats_one) != cache.parameters_digest(stats_two)
    # "No range" must never collide with a concrete date.
    assert cache.parameters_digest({"date_from": None}) != cache.parameters_digest(
        {"date_from": "2026-01-01"}
    )


def test_key_layout_is_namespaced_and_user_scoped() -> None:
    public = cache.data_key("catalog.products", "gen1", "abc")
    private = cache.data_key("user.favorites", "gen1", "abc", user_id=7)
    assert public == "pcbuilder:cache:v1:catalog.products:gen1:abc"
    assert private == "pcbuilder:cache:v1:user:7:user.favorites:gen1:abc"
    assert cache.generation_key("catalog.products") == (
        "pcbuilder:cache:v1:gen:catalog.products"
    )
    assert cache.generation_key("user.favorites", 7) == (
        "pcbuilder:cache:v1:gen:user:7:user.favorites"
    )
    # A 64-character SHA-256 digest, never a raw query string.
    digest = cache.parameters_digest({"q": "secret-ish search"})
    assert len(digest) == 64
    assert "secret" not in digest


def test_no_key_ever_contains_raw_sensitive_values() -> None:
    key = cache.data_key(
        "user.profile_stats",
        "gen1",
        cache.parameters_digest({"counters": "profile"}),
        user_id=12,
    )
    assert "example.com" not in key
    assert "@" not in key
    assert "bearer" not in key.lower()


# ── 5. Corrupt payload ──────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "corrupt",
    [b"", "not json", '{"price": "abc"}', '{"price": "199.99"}', "[1, 2, 3]"],
)
def test_corrupt_payload_is_a_miss_and_is_replaced(
    fake_redis: FakeRedis, corrupt: str
) -> None:
    loader = Loader()
    generation = cache.current_generation("test.scope")
    assert generation is not None
    key = cache.data_key("test.scope", generation, cache.parameters_digest({"page": 1}))
    fake_redis.store[key] = corrupt

    value = _read(loader=loader)

    assert loader.calls == 1
    assert value == _payload()
    counters = cache.metrics.snapshot()["test.scope"]
    assert counters["corrupt"] >= 1
    # The invalid entry was replaced with a valid one.
    assert _read(loader=loader) == _payload()
    assert loader.calls == 1


# ── 6. Redis failures and recovery ──────────────────────────────────────────


@pytest.mark.parametrize("error_factory", [connection_error, timeout_error])
def test_redis_failure_falls_back_to_the_database(
    fake_redis: FakeRedis, error_factory: object
) -> None:
    fake_redis.fail_with(error_factory())  # type: ignore[operator]
    loader = Loader()

    value = _read(loader=loader)
    assert value == _payload()
    assert loader.calls == 1
    assert cache.metrics.snapshot()["test.scope"]["errors"] >= 1

    # Every subsequent request still works while Redis stays broken.
    assert _read(loader=loader) == _payload()
    assert loader.calls == 2


def test_redis_recovers_and_caching_resumes(fake_redis: FakeRedis) -> None:
    fake_redis.fail_with(connection_error())
    loader = Loader()
    _read(loader=loader)
    _read(loader=loader)
    assert loader.calls == 2

    fake_redis.recover()
    _read(loader=loader)
    _read(loader=loader)
    assert loader.calls == 3


def test_loader_errors_propagate_and_are_never_cached(fake_redis: FakeRedis) -> None:
    failure = ValueError("business rule violated")
    loader = Loader(effect=failure)
    with pytest.raises(ValueError, match="business rule violated"):
        _read(loader=loader)
    assert not [
        key for key in fake_redis.store if key.startswith("pcbuilder:cache:v1:test")
    ]


def test_missing_configuration_bypasses_the_cache(disabled_cache: None) -> None:
    loader = Loader()
    _read(loader=loader)
    _read(loader=loader)
    assert loader.calls == 2
    assert cache.metrics.snapshot()["test.scope"]["bypasses"] >= 2


def test_none_result_is_never_published(fake_redis: FakeRedis) -> None:
    loader = Loader(value="placeholder")
    loader.value = None
    assert _read(loader=loader) is None
    assert _read(loader=loader) is None
    assert loader.calls == 2


def test_ineligible_request_skips_redis_entirely(fake_redis: FakeRedis) -> None:
    loader = Loader()
    _read(eligible=False, loader=loader)
    assert loader.calls == 1
    assert fake_redis.operations("get") == []
    assert cache.metrics.snapshot()["test.scope"]["bypasses"] >= 1


def test_oversized_payload_is_not_stored(fake_redis: FakeRedis) -> None:
    loader = Loader(value=_payload(optional="x" * (cache.MAX_ENTRY_BYTES + 1)))
    _read(loader=loader)
    stored = [
        key for key in fake_redis.store if key.startswith("pcbuilder:cache:v1:test")
    ]
    assert stored == []
    _read(loader=loader)
    assert loader.calls == 2


# ── 7. Concurrency and stale republication ──────────────────────────────────


def test_concurrent_misses_all_return_a_valid_value(fake_redis: FakeRedis) -> None:
    loader = Loader()
    results: list[object] = []
    barrier = threading.Barrier(6)

    def worker() -> None:
        barrier.wait()
        results.append(_read(loader=loader))

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert results == [_payload()] * 6
    assert loader.calls >= 1
    # At most one entry per generation and parameter set exists.
    data_keys = [
        key
        for key in fake_redis.store
        if key.startswith("pcbuilder:cache:v1:test.scope:")
    ]
    assert len(data_keys) == 1


def test_slow_loader_cannot_publish_into_a_newer_generation(
    fake_redis: FakeRedis,
) -> None:
    """A read that started before a mutation must not become visible after it."""
    loader = Loader()

    def mutate_during_load() -> None:
        # Simulates a concurrent transaction committing while the loader waits.
        assert cache.advance_generation("test.scope") is True

    loader.on_call = mutate_during_load
    stale_value = _read(loader=loader)
    assert stale_value == _payload()

    # Nothing was published under the old generation, so the next read is a miss
    # and must hit the database again.
    loader.on_call = None
    _read(loader=loader)
    assert loader.calls == 2
    counters = cache.metrics.snapshot()["test.scope"]
    assert counters["stale_publishes"] >= 1


def test_generation_eviction_creates_a_new_unreachable_generation(
    fake_redis: FakeRedis,
) -> None:
    first = cache.current_generation("test.scope")
    assert first is not None
    # Evict the generation key the way `allkeys-lru` would.
    fake_redis.store.pop(cache.generation_key("test.scope"))
    second = cache.current_generation("test.scope")
    assert second is not None
    assert second != first
    # A fresh token is random, so an evicted generation never becomes current.
    fake_redis.store.pop(cache.generation_key("test.scope"))
    third = cache.current_generation("test.scope")
    assert third not in {first, second}


def test_publish_rechecks_the_generation_atomically(fake_redis: FakeRedis) -> None:
    generation = cache.current_generation("test.scope")
    assert generation is not None
    key = cache.data_key("test.scope", generation, "digest")
    fake_redis.store[cache.generation_key("test.scope")] = "different"

    loader = Loader()
    _read(loader=loader)

    assert key not in fake_redis.store
    scripts = [entry for entry in fake_redis.operations("eval")]
    assert scripts, "the conditional publish script must be issued"
    assert "if generation == ARGV[1]" in scripts[0][1][0]


# ── 8. Metrics ──────────────────────────────────────────────────────────────


def test_metrics_are_bounded_per_scope_and_report_latency(
    fake_redis: FakeRedis,
) -> None:
    loader = Loader()
    _read(loader=loader)
    _read(loader=loader)

    snapshot = cache.metrics.snapshot()
    assert list(snapshot) == ["test.scope"]
    counters = snapshot["test.scope"]
    assert counters["hits"] == 1
    assert counters["misses"] == 1
    assert counters["writes"] == 1
    # `calls` counts every recorded outcome (read miss, publish, read hit).
    assert counters["calls"] == 3
    assert counters["latency_seconds"] > 0


def test_no_global_invalidation_command_is_used(fake_redis: FakeRedis) -> None:
    loader = Loader()
    _read(loader=loader)
    cache.advance_generation("test.scope")
    issued = {entry[0] for entry in fake_redis.calls}
    assert issued <= {"ping", "get", "set", "eval", "delete"}


def test_lifecycle_helpers_never_raise(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeRedis()
    fake.fail_with(connection_error())
    monkeypatch.setattr(cache, "get_client", lambda: fake)
    cache.install_client(fake)
    try:
        assert cache.check_connectivity() is False
        cache.close_client()
        assert fake.closed is True
        # Closing twice is a no-op.
        cache.close_client()
    finally:
        cache.install_client(None)


def test_async_client_close_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from tests.cache_fakes import FakeAsyncRedis

    fake = FakeAsyncRedis()
    monkeypatch.setattr(cache, "get_async_client", lambda: fake)
    cache.install_async_client(fake)
    try:
        asyncio.run(cache.aclose_async_client())
        assert fake.closed is True
        asyncio.run(cache.aclose_async_client())
    finally:
        cache.install_async_client(None)


def test_metrics_latency_is_measured_not_guessed(fake_redis: FakeRedis) -> None:
    loader = Loader()
    started = time.perf_counter()
    _read(loader=loader)
    elapsed = time.perf_counter() - started
    recorded = cache.metrics.snapshot()["test.scope"]["latency_seconds"]
    assert 0 < recorded <= elapsed + 0.05
