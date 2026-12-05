"""Redis failure during the currency refresh wait must not cause a 20 s wait or a 503.

`cache.async_read_snapshot()` collapses "healthy Redis, no snapshot yet" and "Redis
is gone" into the same `None`, so a waiter that lost Redis mid-wait kept polling for
the full 20 s budget and then answered 503 even though the rate provider was
reachable. These tests drive the new explicit read status through the real
`ExchangeRateCache` coordination logic, with database-free doubles and short
injectable timings (no real 20-second sleeps).
"""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest

from app.core import cache
from app.services import cache_policy
from app.services import currency_rates as service
from tests.cache_fakes import FakeAsyncRedis

NAME = cache_policy.CURRENCY_SNAPSHOT_NAME
FRESH_AT = datetime(2026, 11, 26, 10, 0, 0, tzinfo=UTC)
STALE_AT = datetime(2026, 11, 26, 8, 0, 0, tzinfo=UTC)


def _snapshot(fetched_at: datetime = FRESH_AT, usd: str = "92") -> Any:
    return service.RateSnapshot(
        rates={"RUB": Decimal(1), "USD": Decimal(usd), "EUR": Decimal(100)},
        rate_date=date(2026, 11, 26),
        fetched_at=fetched_at,
        monotonic_at=0.0,
    )


class FlakyStore:
    """Store double whose Redis availability and lease can change mid-scenario.

    `lease` is one of ``busy`` (another worker refreshes), ``acquirable`` (nobody
    holds it) or ``unavailable`` (Redis does not answer). ``fail_at_read``,
    ``recover_at_read`` and ``recover_at_acquire`` model a transient outage and its
    recovery at a precise point of the coordination sequence. ``fail_reads_from``
    models the state the race requires: snapshot reads fail while the lease
    operation itself keeps answering ``busy``.
    """

    def __init__(
        self,
        *,
        lease: str = "busy",
        available: bool = True,
        shared: Any | None = None,
        stale: bool = False,
        fail_at_read: int | None = None,
        recover_at_read: int | None = None,
        recover_at_acquire: int | None = None,
        publish_at_read: int | None = None,
        pending: Any | None = None,
        fail_reads_from: int | None = None,
        acquirable_from: int | None = None,
    ) -> None:
        self.lease = lease
        self.available = available
        self.shared = shared
        self.stale = stale
        self.fail_at_read = fail_at_read
        self.recover_at_read = recover_at_read
        self.recover_at_acquire = recover_at_acquire
        self.publish_at_read = publish_at_read
        self.pending = pending
        self.fail_reads_from = fail_reads_from
        self.acquirable_from = acquirable_from
        self.reads = 0
        self.acquire_calls = 0
        self.acquired = 0
        self.released = 0
        self.saved: list[Any] = []
        self.save_if_owner_calls: list[str] = []
        self.lease_token = "token"

    async def read(self) -> service.SharedSnapshotRead:
        self.reads += 1
        # Transient transitions: the outage starts and ends exactly once, so the
        # recovery cannot be undone by later reads.
        if self.reads == self.fail_at_read:
            self.available = False
        if self.reads == self.recover_at_read:
            self.available = True
        if self.fail_reads_from is not None and self.reads >= self.fail_reads_from:
            # Snapshot reads fail while the lease path below keeps working.
            return service.SharedSnapshotRead(status="unavailable")
        if not self.available:
            return service.SharedSnapshotRead(status="unavailable")
        if (
            self.publish_at_read is not None
            and self.pending is not None
            and self.reads >= self.publish_at_read
        ):
            self.shared = self.pending
            self.stale = False
            self.pending = None
        if self.shared is None:
            return service.SharedSnapshotRead(status="missing")
        return service.SharedSnapshotRead(
            status="available", snapshot=self.shared, stale=self.stale
        )

    async def load(self) -> tuple[Any, bool] | None:
        read = await self.read()
        if read.snapshot is None:
            return None
        return read.snapshot, read.stale

    async def save(self, snapshot: Any) -> None:
        """Unguarded write, kept so a regression back to it stays visible."""
        self.saved.append(snapshot)
        self.shared = snapshot
        self.stale = False

    async def save_if_owner(self, snapshot: Any, token: str) -> bool:
        """Guarded publication: accepted only for the token this store issued."""
        self.save_if_owner_calls.append(token)
        if not token or token != self.lease_token:
            return False
        self.saved.append(snapshot)
        self.shared = snapshot
        self.stale = False
        return True

    async def acquire(self) -> cache.LeaseResult:
        self.acquire_calls += 1
        if (
            self.recover_at_acquire is not None
            and self.acquire_calls >= self.recover_at_acquire
        ):
            self.available = True
        if not self.available:
            return cache.LeaseResult(status="unavailable")
        if (
            self.acquirable_from is not None
            and self.acquire_calls >= self.acquirable_from
        ):
            # The holder finished and released: the lease is free again.
            self.acquired += 1
            return cache.LeaseResult(status="acquired", token=self.lease_token)
        if self.lease == "busy":
            return cache.LeaseResult(status="busy")
        if self.lease == "acquirable":
            self.acquired += 1
            return cache.LeaseResult(status="acquired", token="token")
        return cache.LeaseResult(status="unavailable")

    async def release(self, attempt: cache.LeaseResult) -> None:
        if attempt.status == "acquired":
            self.released += 1


def _rate_cache(
    store: FlakyStore,
    *,
    wait_poll_seconds: float = 0.005,
    wait_max_seconds: float = 5.0,
) -> service.ExchangeRateCache:
    return service.ExchangeRateCache(
        fetcher=service.fetch_quote,
        monotonic=time.monotonic,
        wall_clock=lambda: FRESH_AT,
        store=store,  # type: ignore[arg-type]
        wait_poll_seconds=wait_poll_seconds,
        wait_max_seconds=wait_max_seconds,
    )


def _ok_fetcher(monkeypatch: pytest.MonkeyPatch, calls: list[int]) -> None:
    """Install a working provider that counts its requests."""

    async def fetcher() -> service.CurrencyQuote:
        calls.append(1)
        return service.CurrencyQuote(
            rates={"RUB": Decimal(1), "USD": Decimal("90.5"), "EUR": Decimal(100)},
            rate_date=date(2026, 11, 26),
        )

    monkeypatch.setattr(service, "fetch_quote", fetcher)


def _failing_fetcher(monkeypatch: pytest.MonkeyPatch, calls: list[int]) -> None:
    async def fetcher() -> service.CurrencyQuote:
        calls.append(1)
        raise service.CurrencyProviderError("provider request failed")

    monkeypatch.setattr(service, "fetch_quote", fetcher)


def _run(coro: Any) -> Any:
    return asyncio.run(coro)


# в”Ђв”Ђ Cache layer: the two states must be distinguishable в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


@pytest.fixture()
def fake_async_client(monkeypatch: pytest.MonkeyPatch) -> FakeAsyncRedis:
    fake = FakeAsyncRedis()
    monkeypatch.setattr(cache, "get_async_client", lambda: fake)
    cache._last_failure_log.clear()
    return fake


def test_a_stored_snapshot_reads_as_available(
    fake_async_client: FakeAsyncRedis,
) -> None:
    fake_async_client.store[cache.snapshot_key(NAME)] = '{"rates": {}}'

    read = _run(cache.async_read_snapshot_status(NAME))

    assert read.status == "available"
    assert read.payload == '{"rates": {}}'


def test_a_reachable_redis_without_a_snapshot_reads_as_missing(
    fake_async_client: FakeAsyncRedis,
) -> None:
    read = _run(cache.async_read_snapshot_status(NAME))

    assert read.status == "missing"
    assert read.payload is None


def test_a_failed_redis_read_is_reported_as_unavailable(
    fake_async_client: FakeAsyncRedis,
) -> None:
    fake_async_client.fail_with(cache.RedisError("redis is gone"))

    read = _run(cache.async_read_snapshot_status(NAME))

    assert read.status == "unavailable"
    assert read.payload is None


def test_an_absent_client_is_reported_as_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(cache, "get_async_client", lambda: None)

    read = _run(cache.async_read_snapshot_status(NAME))

    assert read.status == "unavailable"


def test_the_legacy_reader_keeps_its_none_contract(
    fake_async_client: FakeAsyncRedis,
) -> None:
    assert _run(cache.async_read_snapshot(NAME)) is None
    fake_async_client.store[cache.snapshot_key(NAME)] = "payload"
    assert _run(cache.async_read_snapshot(NAME)) == "payload"
    fake_async_client.fail_with(cache.RedisError("redis is gone"))
    assert _run(cache.async_read_snapshot(NAME)) is None


# в”Ђв”Ђ Currency coordination: outage during the wait в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_a_redis_outage_during_the_wait_falls_back_to_the_provider_promptly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", fail_at_read=2)
    rate_cache = _rate_cache(store, wait_max_seconds=5.0)

    started = time.monotonic()
    snapshot, stale = _run(rate_cache.snapshot())
    elapsed = time.monotonic() - started

    assert len(calls) == 1, "the provider must be asked exactly once"
    assert stale is False
    assert snapshot.rates["USD"] == Decimal("90.5")
    assert elapsed < 1.0, (
        f"the outage must not consume the 20 s budget ({elapsed:.3f}s)"
    )
    assert store.released == 0, "the waiter never owned a lease to release"
    assert store.saved == [], "a fail-open refresh publishes nothing to Redis"
    assert store.save_if_owner_calls == [], "no unowned shared write is attempted"


def test_redis_unavailable_with_a_working_provider_returns_fresh_rates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", available=False)
    rate_cache = _rate_cache(store)

    snapshot, stale = _run(rate_cache.snapshot())

    assert (stale, snapshot.rates["USD"]) == (False, Decimal("90.5"))
    assert len(calls) == 1
    assert store.acquired == 0


def test_a_recovered_redis_that_is_free_lets_the_waiter_fetch_under_the_lease(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Transient outage during the first wait; when the waiter re-checks the lease
    # Redis answers again and nobody holds it.
    store = FlakyStore(lease="acquirable", fail_at_read=2, recover_at_acquire=2)
    rate_cache = _rate_cache(store)

    recovered, stale = _run(rate_cache.snapshot())

    assert stale is False
    assert recovered.rates["USD"] == Decimal("90.5")
    assert len(calls) == 1
    assert store.acquired == 1, "a recovered cache must be coordinated, not bypassed"
    assert store.released == 1


def test_a_recovered_redis_with_a_holder_keeps_waiting_for_its_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Outage during the wait; after the recovery another worker still holds the
    # lease and publishes its snapshot while the waiter polls.
    store = FlakyStore(
        lease="busy",
        fail_at_read=2,
        recover_at_acquire=2,
        publish_at_read=5,
        pending=_snapshot(usd="94"),
    )
    rate_cache = _rate_cache(store)

    snapshot, stale = _run(rate_cache.snapshot())

    assert stale is False
    assert snapshot.rates["USD"] == Decimal(94)
    assert calls == [], "the holder's snapshot must be reused, not duplicated"
    assert store.released == 0


def test_redis_and_provider_failing_without_a_snapshot_is_the_controlled_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _failing_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", available=False)
    rate_cache = _rate_cache(store)

    with pytest.raises(service.ServiceUnavailableError):
        _run(rate_cache.snapshot())
    assert len(calls) == 1


def test_a_stale_local_snapshot_is_still_served_during_an_outage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _failing_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", available=False)
    rate_cache = _rate_cache(store)
    rate_cache._snapshot = service.RateSnapshot(
        rates={"RUB": Decimal(1), "USD": Decimal(80), "EUR": Decimal(100)},
        rate_date=date(2026, 11, 26),
        fetched_at=STALE_AT,
        monotonic_at=time.monotonic() - (service.CACHE_TTL_SECONDS + 10),
    )

    snapshot, stale = _run(rate_cache.snapshot())

    assert stale is True
    assert snapshot.rates["USD"] == Decimal(80)


def test_the_deadline_still_applies_while_redis_stays_healthy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy")  # healthy, empty, never publishes
    rate_cache = _rate_cache(store, wait_poll_seconds=0.02, wait_max_seconds=0.1)

    with pytest.raises(service.ServiceUnavailableError):
        _run(rate_cache.snapshot())

    assert calls == [], "a healthy lease holder must never be duplicated"
    assert store.acquire_calls > 1, "the lease must be re-attempted while waiting"
    assert store.reads < 50, "the poll loop must respect its interval (no busy loop)"
    assert store.released == 0
    assert store.acquired == 0


def test_the_outage_path_does_not_release_the_holders_lease(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", fail_at_read=2)
    rate_cache = _rate_cache(store)

    _run(rate_cache.snapshot())

    assert store.released == 0
    assert store.acquired == 0


# ── The race: a `busy` lease must never be bypassed ────────────────────────


def test_a_busy_lease_is_not_bypassed_when_snapshot_reads_keep_failing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder stays alive while reads fail: fetch must never be started.

    Reproduces the reported race: Worker A owns the lease and Worker B receives
    `busy`, then loses snapshot reads, receives `busy` again and loses reads again.
    Exhausting a fixed retry count must not override the last ownership answer.
    """
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="busy", fail_reads_from=2)
    rate_cache = _rate_cache(store, wait_poll_seconds=0.01, wait_max_seconds=0.1)

    started = time.monotonic()
    with pytest.raises(service.ServiceUnavailableError):
        _run(rate_cache.snapshot())
    elapsed = time.monotonic() - started

    assert calls == [], "a live lease holder must never be duplicated"
    assert store.acquire_calls > 1, "the lease must be re-checked after a read failure"
    assert store.acquired == 0
    assert store.released == 0
    assert store.saved == [], "the bypassing worker must not touch the shared document"
    assert elapsed < 1.0, f"the wait must stay bounded ({elapsed:.3f}s)"


def test_an_uncoordinated_refresh_never_writes_the_shared_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A fail-open fetch (no lease) must stay process-local."""
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Redis answers reads, but the lease operation itself is unavailable.
    store = FlakyStore(lease="unavailable")
    rate_cache = _rate_cache(store)

    snapshot, stale = _run(rate_cache.snapshot())

    assert len(calls) == 1
    assert (stale, snapshot.rates["USD"]) == (False, Decimal("90.5"))
    assert store.saved == [], "an unowned refresh must not overwrite shared Redis"
    assert store.save_if_owner_calls == [], "no guarded write is even attempted"


def test_a_lease_that_becomes_free_is_acquired_before_the_provider_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder finishes during the wait: the waiter takes over correctly."""
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Busy while the first snapshots are unreadable, then the holder releases.
    store = FlakyStore(lease="busy", fail_reads_from=2, acquirable_from=2)
    rate_cache = _rate_cache(store, wait_poll_seconds=0.005, wait_max_seconds=1.0)

    snapshot, stale = _run(rate_cache.snapshot())

    assert (stale, snapshot.rates["USD"]) == (False, Decimal("90.5"))
    assert len(calls) == 1
    assert store.acquired == 1, "the free lease must be taken before fetching"
    assert store.released == 1
    # The owned refresh publishes through the guarded path with its own token.
    assert store.save_if_owner_calls == [store.lease_token]
    assert len(store.saved) == 1


def test_a_released_lease_is_acquired_instead_of_waiting_for_the_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The reported bug: a holder that exits without publishing frees the lease.

    Redis stays healthy and the shared document stays missing the whole time, so
    the waiter must notice the released lease, take ownership itself and refresh.
    Waiting only for a snapshot would sit out the whole deadline and then answer a
    stale value or 503 although the lease was free.
    """
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Busy at first, then released without publishing (the holder's fetch failed).
    store = FlakyStore(lease="busy", acquirable_from=3)
    rate_cache = _rate_cache(store, wait_poll_seconds=0.005, wait_max_seconds=0.5)

    started = time.monotonic()
    snapshot, stale = _run(rate_cache.snapshot())
    elapsed = time.monotonic() - started

    assert (stale, snapshot.rates["USD"]) == (False, Decimal("90.5"))
    assert len(calls) == 1, "the provider is asked exactly once, after acquiring"
    assert store.acquired == 1, "the released lease must be acquired"
    assert store.released == 1, "the acquired lease is released again"
    assert store.save_if_owner_calls == [store.lease_token]
    assert len(store.saved) == 1
    assert elapsed < 0.5, (
        f"the free lease must be found before the deadline ({elapsed:.3f}s)"
    )


def test_a_snapshot_published_while_acquiring_is_adopted_without_a_fetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The owner re-checks the document after taking the lease (no extra request)."""
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    # Nothing on the first read; the holder's document appears right after this
    # worker acquires the now-free lease.
    store = FlakyStore(
        lease="acquirable",
        publish_at_read=2,
        pending=_snapshot(usd="93"),
    )
    rate_cache = _rate_cache(store)

    snapshot, stale = _run(rate_cache.snapshot())

    assert (stale, snapshot.rates["USD"]) == (False, Decimal(93))
    assert calls == [], "an already published document must not be fetched again"
    assert store.acquired == 1
    assert store.released == 1
    assert store.saved == [], "adopting a document never rewrites it"


def test_a_rejected_guarded_write_still_returns_the_fetched_rates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Losing ownership at publication time must not lose the local result."""
    calls: list[int] = []
    _ok_fetcher(monkeypatch, calls)
    store = FlakyStore(lease="acquirable")
    # The lease was replaced by a newer owner between fetch and publication.
    store.lease_token = "someone-else"
    rate_cache = _rate_cache(store)

    snapshot, stale = _run(rate_cache.snapshot())

    assert (stale, snapshot.rates["USD"]) == (False, Decimal("90.5"))
    assert store.save_if_owner_calls == ["token"]
    assert store.saved == [], "a rejected guarded write must not publish"
    assert rate_cache._snapshot is not None, "the local snapshot keeps the new rates"
    assert rate_cache._snapshot.rates["USD"] == Decimal("90.5")
