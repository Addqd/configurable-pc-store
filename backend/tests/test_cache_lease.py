"""The cross-process refresh lease must outlive the provider request (P2 finding).

`SNAPSHOT_LEASE_SECONDS` used to be 5 s while `currency_rates.REQUEST_DEADLINE_SECONDS`
is 15 s, so the holder could lose ownership in the middle of its own fetch and a
second worker could start a duplicate upstream request.

These tests drive the real `app.core.cache` lease primitives against a TTL-aware
fake client with a controllable clock, so nothing sleeps for 5–30 seconds and no
Redis server is involved.
"""

from __future__ import annotations

import asyncio

import pytest

from app.core import cache
from app.services import cache_policy, currency_rates
from tests.cache_fakes import FakeAsyncRedis, FakeClock

NAME = cache_policy.CURRENCY_SNAPSHOT_NAME


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def async_client(monkeypatch: pytest.MonkeyPatch) -> FakeAsyncRedis:
    fake = FakeAsyncRedis(FakeClock())
    monkeypatch.setattr(cache, "get_async_client", lambda: fake)
    cache._last_failure_log.clear()
    return fake


def test_lease_outlives_the_upstream_request_deadline() -> None:
    """30 s lease, 15 s provider deadline, 20 s waiter deadline."""
    assert cache.SNAPSHOT_LEASE_SECONDS == 30
    assert cache.SNAPSHOT_LEASE_SECONDS > currency_rates.REQUEST_DEADLINE_SECONDS
    assert cache.SNAPSHOT_LEASE_SECONDS > currency_rates.SHARED_REFRESH_MAX_WAIT_SECONDS
    assert currency_rates.SHARED_REFRESH_MAX_WAIT_SECONDS > (
        currency_rates.REQUEST_DEADLINE_SECONDS
    )
    assert (
        currency_rates.SHARED_REFRESH_POLL_SECONDS
        < currency_rates.SHARED_REFRESH_MAX_WAIT_SECONDS
    )


def test_the_lease_stays_owned_through_a_six_second_provider_request(
    async_client: FakeAsyncRedis,
) -> None:
    """Six seconds is longer than the old 5 s lease and shorter than 15 s."""

    async def scenario() -> None:
        first = await cache.async_acquire_lease(NAME)
        assert first.status == "acquired"

        # The upstream request of the first worker is still running.
        async_client.clock.advance(6.0)
        second = await cache.async_acquire_lease(NAME)

        assert second.status == "busy", "the holder must not lose the lease mid-fetch"
        # A later request still sees the first worker's ownership.
        async_client.clock.advance(8.0)  # 14 s: just below the 15 s deadline
        third = await cache.async_acquire_lease(NAME)
        assert third.status == "busy"

    _run(scenario())


def test_the_holder_can_still_publish_and_release_after_a_long_fetch(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        lease = await cache.async_acquire_lease(NAME)
        async_client.clock.advance(14.0)

        published = await cache.async_write_snapshot(NAME, '{"rates": {}}', 60)
        assert published is True
        await cache.async_release_lease(NAME, lease.token)

        assert cache.lease_key(NAME) not in async_client.store
        assert cache.snapshot_key(NAME) in async_client.store

    _run(scenario())


def test_an_expired_owner_cannot_delete_a_newer_lease(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        stale_owner = await cache.async_acquire_lease(NAME)
        assert stale_owner.status == "acquired"

        # The lease expires while the original worker is still busy.
        async_client.clock.advance(cache.SNAPSHOT_LEASE_SECONDS + 1)
        assert await async_client.get(cache.lease_key(NAME)) is None

        new_owner = await cache.async_acquire_lease(NAME)
        assert new_owner.status == "acquired"
        assert new_owner.token != stale_owner.token

        # The previous owner's release must not remove the new worker's lease.
        await cache.async_release_lease(NAME, stale_owner.token)
        assert async_client.store[cache.lease_key(NAME)] == new_owner.token

        # The new owner can still release it.
        await cache.async_release_lease(NAME, new_owner.token)
        assert cache.lease_key(NAME) not in async_client.store

    _run(scenario())


def test_the_lease_always_expires_instead_of_blocking_for_ever(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        acquired = await cache.async_acquire_lease(NAME)
        assert acquired.status == "acquired"
        # Redis stores a finite expiry.
        deadline = async_client.expires_at[cache.lease_key(NAME)]
        assert deadline == async_client.clock() + cache.SNAPSHOT_LEASE_SECONDS

        async_client.clock.advance(cache.SNAPSHOT_LEASE_SECONDS)
        assert (await cache.async_acquire_lease(NAME)).status == "acquired"

    _run(scenario())


def test_a_second_worker_waits_and_then_reuses_the_published_snapshot(
    async_client: FakeAsyncRedis,
) -> None:
    """The waiter never becomes the lease owner while the holder is refreshing."""

    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        assert holder.status == "acquired"
        # The holder publishes after a long fetch.
        async_client.clock.advance(14.0)
        await cache.async_write_snapshot(NAME, '{"rates": {}}', 60)

        waiter = await cache.async_acquire_lease(NAME)
        assert waiter.status == "busy"
        assert await cache.async_read_snapshot(NAME) == '{"rates": {}}'

        await cache.async_release_lease(NAME, holder.token)
        recovered = await cache.async_acquire_lease(NAME)
        assert recovered.status == "acquired"

    _run(scenario())


def test_an_unreachable_redis_reports_unavailable_and_never_blocks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(cache, "get_async_client", lambda: None)

    async def scenario() -> None:
        assert (await cache.async_acquire_lease(NAME)).status == "unavailable"
        assert await cache.async_read_snapshot(NAME) is None
        assert await cache.async_write_snapshot(NAME, "{}", 10) is False
        assert (
            await cache.async_write_snapshot_if_owner(NAME, "{}", 10, "token") is False
        )
        # Releasing without a lease must be a no-op, not an error.
        await cache.async_release_lease(NAME, "token")

    _run(scenario())


# ── Token-checked atomic publication ───────────────────────────────────────


def test_the_lease_owner_writes_the_snapshot_with_the_retention_ttl(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        assert holder.status == "acquired"

        stored = await cache.async_write_snapshot_if_owner(
            NAME, '{"rates": {"USD": "92"}}', 3600, holder.token
        )

        assert stored is True
        assert (
            async_client.store[cache.snapshot_key(NAME)] == '{"rates": {"USD": "92"}}'
        )
        assert async_client.expires_at[cache.snapshot_key(NAME)] == (
            async_client.clock() + 3600
        )

    _run(scenario())


def test_a_wrong_token_cannot_write_the_snapshot(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        assert holder.status == "acquired"

        stored = await cache.async_write_snapshot_if_owner(
            NAME, '{"rates": {}}', 60, "some-other-token"
        )

        assert stored is False
        assert cache.snapshot_key(NAME) not in async_client.store
        # The holder's lease is untouched as well.
        assert async_client.store[cache.lease_key(NAME)] == holder.token

    _run(scenario())


def test_an_empty_token_can_never_write_the_snapshot(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        await cache.async_acquire_lease(NAME)

        assert (
            await cache.async_write_snapshot_if_owner(NAME, "payload", 60, "") is False
        )
        assert cache.snapshot_key(NAME) not in async_client.store

    _run(scenario())


def test_an_expired_lease_cannot_write_the_snapshot(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        assert holder.status == "acquired"
        # The worker keeps fetching while its lease expires underneath it.
        async_client.clock.advance(cache.SNAPSHOT_LEASE_SECONDS + 1)

        stored = await cache.async_write_snapshot_if_owner(
            NAME, '{"rates": {}}', 60, holder.token
        )

        assert stored is False
        assert cache.snapshot_key(NAME) not in async_client.store

    _run(scenario())


def test_a_previous_owner_cannot_overwrite_the_new_owners_snapshot(
    async_client: FakeAsyncRedis,
) -> None:
    """Worker A finishes after losing the lease; B's document must survive."""

    async def scenario() -> None:
        old_owner = await cache.async_acquire_lease(NAME)
        assert old_owner.status == "acquired"
        async_client.clock.advance(cache.SNAPSHOT_LEASE_SECONDS + 1)  # A's lease dies

        new_owner = await cache.async_acquire_lease(NAME)
        assert new_owner.status == "acquired"
        assert (
            await cache.async_write_snapshot_if_owner(
                NAME, '{"rates": {"USD": "new"}}', 60, new_owner.token
            )
            is True
        )

        # A finally completes its provider request and tries to publish.
        stale_write = await cache.async_write_snapshot_if_owner(
            NAME, '{"rates": {"USD": "old"}}', 60, old_owner.token
        )

        assert stale_write is False
        assert await cache.async_read_snapshot(NAME) == '{"rates": {"USD": "new"}}'

    _run(scenario())


def test_a_redis_failure_during_the_guarded_write_reports_failure(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        assert holder.status == "acquired"
        async_client.fail_with(cache.RedisError("redis is gone"))

        stored = await cache.async_write_snapshot_if_owner(
            NAME, '{"rates": {}}', 60, holder.token
        )

        assert stored is False
        assert cache.snapshot_key(NAME) not in async_client.store

    _run(scenario())


def test_the_release_stays_token_checked_after_a_guarded_write(
    async_client: FakeAsyncRedis,
) -> None:
    async def scenario() -> None:
        holder = await cache.async_acquire_lease(NAME)
        await cache.async_write_snapshot_if_owner(NAME, "payload", 60, holder.token)

        # A different token must not remove the lease, the holder's must.
        await cache.async_release_lease(NAME, "other")
        assert async_client.store[cache.lease_key(NAME)] == holder.token
        await cache.async_release_lease(NAME, holder.token)
        assert cache.lease_key(NAME) not in async_client.store
        # Releasing never removes the document itself.
        assert await cache.async_read_snapshot(NAME) == "payload"

    _run(scenario())
