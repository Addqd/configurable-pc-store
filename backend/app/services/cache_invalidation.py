"""Cache invalidations bound to the *durable* outcome of a business transaction.

The application commits in the `get_db_session()` dependency, **after** the route or
service body returned. A mutation function that returned, a `flush()` that succeeded
or a released SAVEPOINT therefore prove nothing about durability. This module keeps
the pending invalidations on the SQLAlchemy session and settles them from session
events:

* `register()` attaches the affected cache groups to the transaction that is
  currently open, so a SAVEPOINT owns only what happened inside it.
* `SessionEvents.after_commit` is also dispatched when a SAVEPOINT is released.
  A released SAVEPOINT merges its groups into the enclosing transaction; only the
  outermost commit publishes generations to Redis.
* `SessionEvents.after_soft_rollback` discards the groups of the rolled-back
  transaction — a nested rollback keeps the parent's groups, an outer rollback
  discards everything.
* `SessionEvents.after_transaction_end` settles a transaction that ended without
  committing (`Session.close()`), so an abandoned unit of work cannot leak
  invalidations.
* Repeated registrations inside one transaction are a set union, so a no-op
  mutation (or five changes to the same scope) produces one generation bump.

Nothing in this module executes SQL. The Redis work happens after the commit
returned from the database, is best-effort, and is bounded by the client timeouts in
`app.core.cache`: PostgreSQL stays authoritative and the TTL of an entry is the
final safety limit when Redis is unreachable exactly during an invalidation.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import event, select
from sqlalchemy.orm import Session, SessionTransaction

from app.core import cache
from app.models import Favorite, Review
from app.services import cache_policy
from app.services.cache_policy import CachePolicy

log = logging.getLogger(__name__)

_PENDING_KEY = "cache_invalidations"


@dataclass(frozen=True, slots=True)
class CacheTarget:
    """One generation to advance: a public scope or one account's private scope."""

    scope: str
    user_id: int | None = None


def target(policy: CachePolicy, user_id: int | None = None) -> CacheTarget:
    """`CacheTarget` of a policy, carrying the owner id for a private scope."""
    scope, owner = policy.target(user_id)
    return CacheTarget(scope=scope, user_id=owner)


# ── Pending-invalidation bookkeeping ────────────────────────────────────────

_PendingBuckets = dict[SessionTransaction | None, set[CacheTarget]]


def _buckets(db: Session) -> _PendingBuckets:
    buckets = db.info.get(_PENDING_KEY)
    if not isinstance(buckets, dict):
        buckets = {}
        db.info[_PENDING_KEY] = buckets
    return buckets


def _current_transaction(db: Session) -> SessionTransaction | None:
    """The innermost transaction that owns a new invalidation."""
    return db.get_nested_transaction() or db.get_transaction()


def register(db: Session, *targets: CacheTarget) -> None:
    """Attach cache groups to the transaction that owns the current changes.

    Called by mutation services after PostgreSQL accepted the change; the groups
    are only published once that transaction reaches its outermost commit.
    """
    wanted = {item for item in targets if item.scope}
    if not wanted:
        return
    _buckets(db).setdefault(_current_transaction(db), set()).update(wanted)


def pending_targets(db: Session) -> set[CacheTarget]:
    """Every group still waiting for a commit (diagnostics and tests)."""
    collected: set[CacheTarget] = set()
    for items in _buckets(db).values():
        collected.update(items)
    return collected


def _discard(buckets: _PendingBuckets, transaction: SessionTransaction) -> None:
    """Drop the invalidations of a transaction that did not commit."""
    buckets.pop(transaction, None)
    if transaction.parent is None:
        # Registrations queued before the first transaction belonged to its work.
        buckets.pop(None, None)


def _merge(targets: set[CacheTarget], source: Iterable[CacheTarget] | None) -> None:
    if source:
        targets.update(source)


def flush_targets(targets: Iterable[CacheTarget]) -> int:
    """Advance the generations of the target scopes; returns how many succeeded."""
    advanced = 0
    for item in sorted(targets, key=lambda entry: (entry.scope, entry.user_id or 0)):
        if cache.advance_generation(item.scope, item.user_id):
            advanced += 1
        else:
            # A single bounded failure stops the loop: the remaining groups would
            # most likely fail the same way and only add latency to a response.
            break
    return advanced


@event.listens_for(Session, "after_commit")
def _settle_committed_invalidations(session: Session) -> None:
    """Merge a released SAVEPOINT, publish the outermost commit."""
    buckets = session.info.get(_PENDING_KEY)
    if not isinstance(buckets, dict):
        return
    # Inside `after_commit` these attributes still point at the transaction that
    # just committed; `close()` resets them only afterwards.
    transaction = session.get_nested_transaction() or session.get_transaction()
    if transaction is None:
        return
    pending = buckets.pop(transaction, None)
    if transaction.nested:
        if pending:
            _merge(buckets.setdefault(transaction.parent, set()), pending)
        return
    settled: set[CacheTarget] = set()
    _merge(settled, pending)
    _merge(settled, buckets.pop(None, None))
    if settled:
        flush_targets(settled)


@event.listens_for(Session, "after_soft_rollback")
def _discard_rolled_back_invalidations(
    session: Session, previous_transaction: SessionTransaction | None
) -> None:
    """Discard the invalidations of the rolled-back transaction only."""
    buckets = session.info.get(_PENDING_KEY)
    if not isinstance(buckets, dict) or previous_transaction is None:
        return
    _discard(buckets, previous_transaction)


@event.listens_for(Session, "after_transaction_end")
def _discard_abandoned_invalidations(
    session: Session, transaction: SessionTransaction
) -> None:
    """Settle a transaction that ended without committing.

    `after_commit` already popped the bucket of a committed transaction, so a
    bucket still present here belongs to a transaction that was rolled back or
    abandoned by `Session.close()`.
    """
    buckets = session.info.get(_PENDING_KEY)
    if not isinstance(buckets, dict):
        return
    _discard(buckets, transaction)


# ── Mutation → cache group mapping ──────────────────────────────────────────
#
# Every writer in the application calls one of the functions below instead of
# naming scopes itself, so the mapping between a business change and the affected
# read groups is reviewable in one place.


def catalog_changed(db: Session, *, product_images: bool = False) -> None:
    """A product row changed: pages, detail, filters, suggestions, recommendations."""
    groups = [
        target(cache_policy.CATALOG_PRODUCTS),
        target(cache_policy.CATALOG_FILTERS),
        target(cache_policy.CATALOG_SUGGESTIONS),
        target(cache_policy.CATALOG_SIMILAR),
        target(cache_policy.PRODUCT_DETAIL),
        target(cache_policy.ADMIN_STATS),
    ]
    if product_images:
        groups.append(target(cache_policy.PRODUCT_IMAGES))
    register(db, *groups)


def catalog_dictionaries_changed(db: Session) -> None:
    """A category, product type or manufacturer changed."""
    register(
        db,
        target(cache_policy.CATALOG_DICTIONARIES),
        target(cache_policy.CATALOG_FILTERS),
        target(cache_policy.ADMIN_PRODUCT_OPTIONS),
        target(cache_policy.CATALOG_SUGGESTIONS),
    )


def product_images_changed(db: Session) -> None:
    """Gallery metadata, ordering or the cover image of one product changed."""
    register(
        db,
        target(cache_policy.PRODUCT_IMAGES),
        target(cache_policy.PRODUCT_DETAIL),
        target(cache_policy.CATALOG_PRODUCTS),
        target(cache_policy.CATALOG_SIMILAR),
        target(cache_policy.ADMIN_STATS),
    )


def product_options_changed(db: Session) -> None:
    """A characteristic dictionary row may have been inserted by a product write."""
    register(
        db,
        target(cache_policy.SPEC_DEFINITIONS),
        target(cache_policy.SPEC_OPTIONS),
        target(cache_policy.ADMIN_DEFINITIONS),
        target(cache_policy.PRODUCT_DETAIL),
    )


def reviews_changed(
    db: Session,
    *,
    author_id: int | None = None,
    public: bool = True,
) -> None:
    """A review was created, edited, moderated or deleted.

    `public=False` covers a change that can only affect the author's own counters
    (an unpublished draft of an admin-authored review still affects moderation,
    so the safe default is to invalidate the public group).
    """
    groups = [
        target(cache_policy.PRODUCT_DETAIL),
        target(cache_policy.CATALOG_PRODUCTS),
        # Similar-product summaries carry the same `_ratings()` aggregate (average
        # rating and review count) as a product detail or a catalog card, so they
        # are invalidated with them: otherwise a published review left stale
        # ratings in the recommendations for the whole 300 s TTL.
        target(cache_policy.CATALOG_SIMILAR),
        target(cache_policy.ADMIN_STATS),
    ]
    if public:
        groups.append(target(cache_policy.REVIEWS_PUBLIC))
    if author_id is not None:
        groups.append(target(cache_policy.USER_PROFILE_STATS, author_id))
    register(db, *groups)


def user_identity_changed(db: Session, user_id: int) -> None:
    """A display name or avatar changed: public reviews and own counters."""
    register(
        db,
        target(cache_policy.REVIEWS_PUBLIC),
        target(cache_policy.CATALOG_PRODUCTS),
        target(cache_policy.USER_PROFILE_STATS, user_id),
    )


def favorites_changed(db: Session, user_id: int) -> None:
    """One account's favorites changed: its pages, filters and counter."""
    register(
        db,
        target(cache_policy.USER_FAVORITES, user_id),
        target(cache_policy.USER_FAVORITES_FILTERS, user_id),
        target(cache_policy.USER_PROFILE_STATS, user_id),
    )


def order_created(db: Session, user_id: int) -> None:
    """A demo order was written: analytics and the purchaser's order counter."""
    register(
        db,
        target(cache_policy.ADMIN_STATS),
        target(cache_policy.USER_PROFILE_STATS, user_id),
    )


def audit_event_recorded(db: Session) -> None:
    """An audit row was added; the admin filter vocabulary may have changed."""
    register(db, target(cache_policy.ADMIN_EVENT_FILTERS))


def review_product_ids(db: Session, user_id: int) -> set[int]:
    """Products one account reviewed.

    Read *before* an account deletion removes the cascade, so the deletion can
    invalidate exactly the public groups it really affects.
    """
    return set(
        db.scalars(select(Review.product_id).where(Review.user_id == user_id)).all()
    )


def favorite_product_ids(db: Session, user_id: int) -> set[int]:
    """Products one account favorited, read before the deletion cascade."""
    return set(
        db.scalars(select(Favorite.product_id).where(Favorite.user_id == user_id)).all()
    )


def user_deleted(
    db: Session,
    user_id: int,
    *,
    reviewed_products: Iterable[int] = (),
    favorited_products: Iterable[int] = (),
) -> None:
    """An account was deleted; its cascades changed public aggregate data.

    The affected product ids are passed in because the cascade removes the very
    rows that identify them. Historical sales facts survive the deletion, so the
    analytics group is always invalidated while review groups are only touched
    when the account really had reviews.
    """
    groups = [
        target(cache_policy.USER_FAVORITES, user_id),
        target(cache_policy.USER_FAVORITES_FILTERS, user_id),
        target(cache_policy.USER_PROFILE_STATS, user_id),
        target(cache_policy.ADMIN_STATS),
    ]
    reviewed = tuple(reviewed_products)
    favorited = tuple(favorited_products)
    if reviewed:
        groups.extend(
            (
                target(cache_policy.REVIEWS_PUBLIC),
                target(cache_policy.PRODUCT_DETAIL),
                target(cache_policy.CATALOG_PRODUCTS),
                # The cascade removed published reviews, which changes the ratings
                # shown for *other* products in the recommendations.
                target(cache_policy.CATALOG_SIMILAR),
            )
        )
    if favorited:
        # A favorite row carries no public data of its own, but the counters and
        # the product statistics read the same tables.
        groups.append(target(cache_policy.CATALOG_PRODUCTS))
    register(db, *groups)
    if reviewed or favorited:
        log.debug(
            "account %s deletion affects %d reviewed and %d favorited products",
            user_id,
            len(reviewed),
            len(favorited),
        )
