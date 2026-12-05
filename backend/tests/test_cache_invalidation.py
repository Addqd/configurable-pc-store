"""Transaction-safe cache invalidation: commit, rollback, SAVEPOINT, dedupe.

These tests drive the real event handlers of `app.services.cache_invalidation`
with `FakeSession`, a double that reproduces the transaction stack the handlers
read. No PostgreSQL database is involved: the project has no isolated test
database, and the handler logic never executes SQL.

The wiring *to* SQLAlchemy is asserted separately through
`sqlalchemy.event.contains`, so the handlers are proven to be attached to the real
`Session` class events as well.
"""

from __future__ import annotations

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core import cache
from app.services import cache_invalidation, cache_policy
from tests.cache_fakes import (
    FakeRedis,
    FakeSession,
    connection_error,
)

CATALOG = cache.generation_key(cache_policy.CATALOG_PRODUCTS.scope)
DETAIL = cache.generation_key(cache_policy.PRODUCT_DETAIL.scope)
FAVORITES = cache.generation_key(cache_policy.USER_FAVORITES.scope, 7)


def _generation(fake: FakeRedis, key: str) -> str | None:
    return fake.store.get(key)


def _publish_public_entry(fake: FakeRedis, scope: str) -> None:
    """Write one entry under the current generation so a bump can orphan it."""
    generation = cache.current_generation(scope)
    assert generation is not None
    fake.store[cache.data_key(scope, generation, "digest")] = '{"page":1}'


# в”Ђв”Ђ Wiring в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


@pytest.mark.parametrize(
    "event_name",
    ["after_commit", "after_soft_rollback", "after_transaction_end"],
)
def test_handlers_are_registered_on_the_real_session_class(event_name: str) -> None:
    handlers = {
        "after_commit": cache_invalidation._settle_committed_invalidations,
        "after_soft_rollback": cache_invalidation._discard_rolled_back_invalidations,
        "after_transaction_end": cache_invalidation._discard_abandoned_invalidations,
    }
    assert event.contains(Session, event_name, handlers[event_name]) is True


# в”Ђв”Ђ 9. Invalidation after the outermost commit в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_generation_advances_only_after_the_outermost_commit(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    before = _generation(fake_redis, CATALOG)

    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    assert cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    # Nothing reached Redis yet: the transaction has not committed.
    assert _generation(fake_redis, CATALOG) == before

    session.commit_outer()  # type: ignore[arg-type]

    assert _generation(fake_redis, CATALOG) != before
    assert cache_invalidation.pending_targets(session) == set()  # type: ignore[arg-type]


def test_advancing_a_generation_orphans_the_previous_entries(
    fake_redis: FakeRedis,
) -> None:
    _publish_public_entry(fake_redis, cache_policy.CATALOG_PRODUCTS.scope)
    stale_keys = set(fake_redis.store)
    session = FakeSession()

    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]

    new_generation = _generation(fake_redis, CATALOG)
    assert new_generation is not None
    # The old data key still physically exists (TTL reclaims it) but is now
    # unreachable: a reader asks for the new generation only.
    fresh = cache.data_key(
        cache_policy.CATALOG_PRODUCTS.scope, new_generation, "digest"
    )
    assert fresh not in stale_keys
    assert fresh not in fake_redis.store


def test_a_no_op_mutation_produces_no_redis_traffic(fake_redis: FakeRedis) -> None:
    session = FakeSession()
    cache_invalidation.register(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]
    assert fake_redis.operations("set") == []


def test_repeated_registrations_in_one_transaction_are_deduplicated(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    for _ in range(5):
        cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    pending = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert cache_invalidation.CacheTarget(scope="catalog.products") in pending
    assert len(pending) == len({item for item in pending})

    session.commit_outer()  # type: ignore[arg-type]

    bumps = [
        entry
        for entry in fake_redis.operations("set")
        if entry[1][0] == cache.generation_key(cache_policy.CATALOG_PRODUCTS.scope)
    ]
    assert len(bumps) == 1


# в”Ђв”Ђ 10. Rollback в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_outer_rollback_discards_every_pending_invalidation(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    before = _generation(fake_redis, CATALOG)

    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    session.rollback_outer()  # type: ignore[arg-type]

    assert cache_invalidation.pending_targets(session) == set()  # type: ignore[arg-type]
    assert _generation(fake_redis, CATALOG) == before


def test_abandoned_transaction_discards_invalidations(
    fake_redis: FakeRedis,
) -> None:
    """`Session.close()` ends a transaction without a rollback event."""
    session = FakeSession()
    cache_invalidation.favorites_changed(session, 7)  # type: ignore[arg-type]
    session.close()  # type: ignore[arg-type]
    assert _generation(fake_redis, FAVORITES) is None
    assert cache_invalidation.pending_targets(session) == set()  # type: ignore[arg-type]


# в”Ђв”Ђ 11. SAVEPOINT semantics в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_released_savepoint_merges_into_the_parent_and_publishes_once(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    before = _generation(fake_redis, CATALOG)

    session.open_savepoint()
    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    session.release_savepoint()  # type: ignore[arg-type]

    # Releasing a SAVEPOINT is not a durable commit.
    assert _generation(fake_redis, CATALOG) == before
    assert cache_invalidation.CacheTarget(scope="catalog.products") in (
        cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    )

    session.commit_outer()  # type: ignore[arg-type]
    assert _generation(fake_redis, CATALOG) != before


def test_rolled_back_savepoint_drops_only_its_own_invalidations(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    before = _generation(fake_redis, CATALOG)

    session.open_savepoint()
    cache_invalidation.favorites_changed(session, 7)  # type: ignore[arg-type]
    session.rollback_savepoint()  # type: ignore[arg-type]

    pending = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert cache_invalidation.CacheTarget(scope="catalog.products") in pending
    assert not any(item.scope.startswith("user.") for item in pending)

    session.commit_outer()  # type: ignore[arg-type]
    assert _generation(fake_redis, CATALOG) != before
    assert _generation(fake_redis, FAVORITES) is None


def test_outer_rollback_after_a_released_savepoint_discards_everything(
    fake_redis: FakeRedis,
) -> None:
    session = FakeSession()
    session.open_savepoint()
    cache_invalidation.reviews_changed(session, author_id=7)  # type: ignore[arg-type]
    session.release_savepoint()  # type: ignore[arg-type]

    session.rollback_outer()  # type: ignore[arg-type]

    assert cache_invalidation.pending_targets(session) == set()  # type: ignore[arg-type]
    assert fake_redis.operations("set") == []


def test_nested_savepoints_settle_once(fake_redis: FakeRedis) -> None:
    session = FakeSession()
    session.open_savepoint()
    cache_invalidation.product_images_changed(session)  # type: ignore[arg-type]
    session.release_savepoint()  # type: ignore[arg-type]
    # A second SAVEPOINT adds a different group.
    session.open_savepoint()
    cache_invalidation.product_options_changed(session)  # type: ignore[arg-type]
    session.release_savepoint()  # type: ignore[arg-type]

    session.commit_outer()  # type: ignore[arg-type]

    touched = {
        entry[1][0]
        for entry in fake_redis.operations("set")
        if entry[1][0].startswith("pcbuilder:cache:v1:gen:")
    }
    assert cache.generation_key(cache_policy.PRODUCT_IMAGES.scope) in touched
    assert cache.generation_key(cache_policy.SPEC_OPTIONS.scope) in touched
    # Every generation is written at most once per committed transaction.
    assert len(touched) == len(fake_redis.operations("set"))


# в”Ђв”Ђ Redis outage during invalidation в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_invalidation_failure_is_logged_and_never_raised(
    fake_redis: FakeRedis, caplog: pytest.LogCaptureFixture
) -> None:
    session = FakeSession()
    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    fake_redis.fail_with(connection_error())

    session.commit_outer()  # type: ignore[arg-type]  # must not raise

    assert "cache" in caplog.text.lower()
    # The pending state is settled either way: it must not linger forever.
    assert cache_invalidation.pending_targets(session) == set()  # type: ignore[arg-type]


def test_a_single_timeout_stops_the_remaining_bumps(fake_redis: FakeRedis) -> None:
    session = FakeSession()
    cache_invalidation.catalog_changed(session)  # type: ignore[arg-type]
    fake_redis.fail_with(connection_error())

    session.commit_outer()  # type: ignore[arg-type]
    assert len(fake_redis.operations("set")) <= 1


# в”Ђв”Ђ Group mapping в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def test_catalog_change_maps_to_every_affected_public_group() -> None:
    session = FakeSession()
    cache_invalidation.catalog_changed(session, product_images=True)  # type: ignore[arg-type]
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert scopes == {
        cache_policy.CATALOG_PRODUCTS.scope,
        cache_policy.CATALOG_FILTERS.scope,
        cache_policy.CATALOG_SUGGESTIONS.scope,
        cache_policy.CATALOG_SIMILAR.scope,
        cache_policy.PRODUCT_DETAIL.scope,
        cache_policy.ADMIN_STATS.scope,
        cache_policy.PRODUCT_IMAGES.scope,
    }


def test_review_change_maps_to_reviews_ratings_and_analytics() -> None:
    session = FakeSession()
    cache_invalidation.reviews_changed(session, author_id=11)  # type: ignore[arg-type]
    targets = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert cache_invalidation.CacheTarget(cache_policy.REVIEWS_PUBLIC.scope) in targets
    assert cache_invalidation.CacheTarget(cache_policy.PRODUCT_DETAIL.scope) in targets
    assert (
        cache_invalidation.CacheTarget(cache_policy.CATALOG_PRODUCTS.scope) in targets
    )
    assert cache_invalidation.CacheTarget(cache_policy.ADMIN_STATS.scope) in targets
    assert (
        cache_invalidation.CacheTarget(cache_policy.USER_PROFILE_STATS.scope, 11)
        in targets
    )


def test_favorite_change_stays_inside_the_owner_scope() -> None:
    session = FakeSession()
    cache_invalidation.favorites_changed(session, 42)  # type: ignore[arg-type]
    targets = cache_invalidation.pending_targets(session)  # type: ignore[arg-type]
    assert targets == {
        cache_invalidation.CacheTarget(cache_policy.USER_FAVORITES.scope, 42),
        cache_invalidation.CacheTarget(cache_policy.USER_FAVORITES_FILTERS.scope, 42),
        cache_invalidation.CacheTarget(cache_policy.USER_PROFILE_STATS.scope, 42),
    }


def test_order_creation_maps_to_analytics_and_the_purchaser_only() -> None:
    session = FakeSession()
    cache_invalidation.order_created(session, 5)  # type: ignore[arg-type]
    assert cache_invalidation.pending_targets(session) == {  # type: ignore[arg-type]
        cache_invalidation.CacheTarget(cache_policy.ADMIN_STATS.scope),
        cache_invalidation.CacheTarget(cache_policy.USER_PROFILE_STATS.scope, 5),
    }


def test_user_deletion_without_reviews_avoids_public_review_groups() -> None:
    session = FakeSession()
    cache_invalidation.user_deleted(session, 9)  # type: ignore[arg-type]
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert cache_policy.REVIEWS_PUBLIC.scope not in scopes
    assert cache_policy.ADMIN_STATS.scope in scopes
    assert cache_policy.USER_FAVORITES.scope in scopes


def test_user_deletion_with_reviews_invalidates_public_aggregates() -> None:
    session = FakeSession()
    cache_invalidation.user_deleted(  # type: ignore[arg-type]
        session, 9, reviewed_products=[1, 2], favorited_products=[3]
    )
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert {
        cache_policy.REVIEWS_PUBLIC.scope,
        cache_policy.PRODUCT_DETAIL.scope,
        cache_policy.CATALOG_PRODUCTS.scope,
        cache_policy.ADMIN_STATS.scope,
        cache_policy.USER_PROFILE_STATS.scope,
    } <= scopes


def test_audit_event_invalidates_the_admin_filter_vocabulary() -> None:
    session = FakeSession()
    cache_invalidation.audit_event_recorded(session)  # type: ignore[arg-type]
    assert cache_invalidation.pending_targets(session) == {  # type: ignore[arg-type]
        cache_invalidation.CacheTarget(cache_policy.ADMIN_EVENT_FILTERS.scope)
    }


def test_private_targets_carry_the_owner_id() -> None:
    public = cache_invalidation.target(cache_policy.USER_FAVORITES, 3)
    assert public.user_id == 3
    anonymous = cache_invalidation.target(cache_policy.CATALOG_PRODUCTS, 3)
    assert anonymous.user_id is None
