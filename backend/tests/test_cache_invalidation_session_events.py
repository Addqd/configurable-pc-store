"""Transaction-event tests with a real SQLAlchemy `Session` and no database.

The existing suite drives the invalidation hooks with `FakeSession`, a double that
models the transaction stack. These tests close that gap: they use an actual
`sqlalchemy.orm.Session` that has **no engine and no connection**, so no PostgreSQL
or SQLite database is created, while the real SQLAlchemy event dispatch still runs:

* `Session.commit()` on an open transaction dispatches `after_commit`,
* `Session.rollback()` dispatches `after_soft_rollback`,
* releasing a `begin_nested()` SAVEPOINT dispatches `after_commit` for the nested
  transaction only and merges its groups into the parent,
* `Session.close()` dispatches `after_transaction_end`.

Redis is the in-memory `FakeRedis` double, so the published generations are directly
observable.
"""

from __future__ import annotations

import pytest
from sqlalchemy.orm import Session

from app.core import cache
from app.services import cache_invalidation, cache_policy
from tests.cache_fakes import FakeRedis

CATALOG = cache_policy.CATALOG_PRODUCTS.scope
FAVORITES = cache_policy.USER_FAVORITES.scope


def _generation(fake: FakeRedis, scope: str, user_id: int | None = None) -> str | None:
    return fake.store.get(cache.generation_key(scope, user_id))


def test_a_bindless_session_needs_no_database_but_dispatches_the_events() -> None:
    session = Session()
    try:
        assert session.bind is None
        assert session.get_transaction() is None
    finally:
        session.close()


def test_invalidations_are_published_only_after_the_real_commit(
    fake_redis: FakeRedis,
) -> None:
    before = _generation(fake_redis, CATALOG)
    session = Session()
    try:
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=CATALOG)
        )
        assert cache_invalidation.pending_targets(session)
        assert _generation(fake_redis, CATALOG) == before

        session.commit()
        assert _generation(fake_redis, CATALOG) != before
        assert cache_invalidation.pending_targets(session) == set()
    finally:
        session.close()


def test_a_real_rollback_discards_the_pending_invalidations(
    fake_redis: FakeRedis,
) -> None:
    before = _generation(fake_redis, CATALOG)
    session = Session()
    try:
        session.begin()
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=CATALOG)
        )
        session.rollback()

        assert cache_invalidation.pending_targets(session) == set()
        assert _generation(fake_redis, CATALOG) == before
    finally:
        session.close()


def test_a_real_released_savepoint_merges_and_publishes_once(
    fake_redis: FakeRedis,
) -> None:
    before = _generation(fake_redis, CATALOG)
    session = Session()
    try:
        nested = session.begin_nested()
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=CATALOG)
        )
        nested.commit()

        # Releasing a SAVEPOINT is not a durable commit.
        assert _generation(fake_redis, CATALOG) == before
        assert cache_invalidation.CacheTarget(scope=CATALOG) in (
            cache_invalidation.pending_targets(session)
        )

        session.commit()
        assert _generation(fake_redis, CATALOG) != before
        bumps = [
            entry
            for entry in fake_redis.operations("set")
            if entry[1][0] == cache.generation_key(CATALOG)
        ]
        assert len(bumps) == 1
    finally:
        session.close()


def test_a_real_rolled_back_savepoint_keeps_the_parent_groups(
    fake_redis: FakeRedis,
) -> None:
    catalog_before = _generation(fake_redis, CATALOG)
    session = Session()
    try:
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=CATALOG)
        )
        nested = session.begin_nested()
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=FAVORITES, user_id=7)
        )
        nested.rollback()

        pending = cache_invalidation.pending_targets(session)
        assert cache_invalidation.CacheTarget(scope=CATALOG) in pending
        assert not any(item.scope == FAVORITES for item in pending)

        session.commit()
        assert _generation(fake_redis, CATALOG) != catalog_before
        assert _generation(fake_redis, FAVORITES, 7) is None
    finally:
        session.close()


def test_closing_a_session_with_an_open_transaction_discards_its_groups(
    fake_redis: FakeRedis,
) -> None:
    before = _generation(fake_redis, CATALOG)
    session = Session()
    session.begin()
    cache_invalidation.register(session, cache_invalidation.CacheTarget(scope=CATALOG))

    session.close()

    assert cache_invalidation.pending_targets(session) == set()
    assert _generation(fake_redis, CATALOG) == before


def test_several_registrations_in_one_real_transaction_publish_one_bump(
    fake_redis: FakeRedis,
) -> None:
    session = Session()
    try:
        for _ in range(4):
            cache_invalidation.register(
                session, cache_invalidation.CacheTarget(scope=CATALOG)
            )
        session.commit()

        bumps = [
            entry
            for entry in fake_redis.operations("set")
            if entry[1][0] == cache.generation_key(CATALOG)
        ]
        assert len(bumps) == 1
    finally:
        session.close()


@pytest.mark.parametrize("scope,user_id", [(CATALOG, None), (FAVORITES, 11)])
def test_an_uncommitted_real_transaction_never_reaches_redis(
    fake_redis: FakeRedis, scope: str, user_id: int | None
) -> None:
    session = Session()
    try:
        session.begin()
        cache_invalidation.register(
            session, cache_invalidation.CacheTarget(scope=scope, user_id=user_id)
        )
        assert _generation(fake_redis, scope, user_id) is None
        assert fake_redis.operations("set") == []
    finally:
        session.close()
