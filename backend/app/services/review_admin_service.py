"""Review administration and moderation.

Customer review content is owned by the customer: an administrator may publish,
unpublish, reply and re-date it, but may only edit author/rating/body on
administratively authored reviews. Every change is journaled.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models import Product, Review, User
from app.schemas.admin_reviews import (
    AdminPaginatedReviewsOut,
    AdminReviewCreate,
    AdminReviewOut,
    AdminReviewUpdate,
)
from app.services import cache_invalidation, event_service, social_service
from app.services.errors import ConflictError, InvalidInputError, NotFoundError
from app.services.sql_utils import like_pattern

SORT_ORDERS: dict[str, tuple[Any, ...]] = {
    "displayed_desc": (Review.displayed_at.desc(), Review.id.desc()),
    "displayed_asc": (Review.displayed_at.asc(), Review.id.asc()),
    "created_desc": (Review.created_at.desc(), Review.id.desc()),
    "created_asc": (Review.created_at.asc(), Review.id.asc()),
    "rating_desc": (Review.rating.desc(), Review.displayed_at.desc(), Review.id.desc()),
    "rating_asc": (Review.rating.asc(), Review.displayed_at.desc(), Review.id.asc()),
    "id_desc": (Review.id.desc(),),
    "id_asc": (Review.id.asc(),),
}
DEFAULT_SORT = "displayed_desc"

_CONTENT_FIELDS = frozenset({"author_name", "rating", "body"})


def _required[T](value: T | None, field: str) -> T:
    """Narrow a required field; `AdminReviewUpdate` already rejects explicit nulls."""
    if value is None:  # pragma: no cover - guarded by the request schema
        raise InvalidInputError(f"{field} cannot be null")
    return value


def reviewer_name(review: Review) -> str:
    if review.source == "admin":
        return review.author_name or "Anonymous"
    if review.user is not None:
        return review.user.display_name
    return "Anonymous"


def serialize(review: Review) -> AdminReviewOut:
    return AdminReviewOut(
        id=review.id,
        product_id=review.product_id,
        product_slug=review.product.slug if review.product else "",
        product_name=review.product.name if review.product else "",
        user_id=review.user_id,
        source=review.source,
        author_name=review.author_name,
        reviewer_name=reviewer_name(review),
        rating=review.rating,
        body=review.body,
        is_published=review.is_published,
        store_reply=review.store_reply,
        displayed_at=review.displayed_at,
        created_at=review.created_at,
        updated_at=review.updated_at,
    )


def _load_review(db: Session, review_id: int) -> Review:
    review = db.scalar(
        select(Review)
        .where(Review.id == review_id)
        .options(joinedload(Review.product), joinedload(Review.user))
    )
    if review is None:
        raise NotFoundError("Review not found")
    return review


def _lock_review(db: Session, review_id: int) -> Review:
    """Lock the review row and return its current state (#6).

    A bare `SELECT ... FOR UPDATE` without `joinedload` is used on purpose:
    PostgreSQL rejects `FOR UPDATE` on the nullable side of an outer join.
    `populate_existing` guarantees the version compared below is the row as it is
    now, not a cached instance from an earlier statement.
    """
    review = db.scalar(
        select(Review)
        .where(Review.id == review_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if review is None:
        raise NotFoundError("Review not found")
    return review


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def list_reviews(
    db: Session,
    *,
    review_id: int | None = None,
    product_id: int | None = None,
    page: int = 1,
    page_size: int = 20,
    q: str | None = None,
    status: str = "all",
    source: str = "all",
    min_rating: int | None = None,
    max_rating: int | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    has_reply: bool | None = None,
    sort: str = DEFAULT_SORT,
) -> AdminPaginatedReviewsOut:
    statement = select(Review.id).outerjoin(User, User.id == Review.user_id)
    if review_id is not None:
        # Address one concrete review even when it is outside the first page.
        statement = statement.where(Review.id == review_id)
    if product_id is not None:
        statement = statement.where(Review.product_id == product_id)
    if status == "published":
        statement = statement.where(Review.is_published.is_(True))
    elif status == "unpublished":
        statement = statement.where(Review.is_published.is_(False))
    if source in ("user", "admin"):
        statement = statement.where(Review.source == source)
    if min_rating is not None:
        statement = statement.where(Review.rating >= min_rating)
    if max_rating is not None:
        statement = statement.where(Review.rating <= max_rating)
    if date_from is not None:
        statement = statement.where(
            Review.displayed_at >= datetime.combine(date_from, time.min, UTC)
        )
    if date_to is not None:
        statement = statement.where(
            Review.displayed_at
            < datetime.combine(date_to + timedelta(days=1), time.min, UTC)
        )
    if has_reply is True:
        statement = statement.where(
            Review.store_reply.is_not(None), Review.store_reply != ""
        )
    elif has_reply is False:
        statement = statement.where(
            or_(Review.store_reply.is_(None), Review.store_reply == "")
        )
    if q and q.strip():
        pattern = like_pattern(q)
        statement = statement.where(
            or_(
                Review.body.ilike(pattern, escape="\\"),
                Review.author_name.ilike(pattern, escape="\\"),
                User.display_name.ilike(pattern, escape="\\"),
            )
        )
    total = int(db.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    order_by = SORT_ORDERS.get(sort, SORT_ORDERS[DEFAULT_SORT])
    ids = list(
        db.scalars(
            statement.order_by(*order_by)
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
    )
    rows: dict[int, Review] = {}
    if ids:
        loaded = db.scalars(
            select(Review)
            .where(Review.id.in_(ids))
            .options(joinedload(Review.product), selectinload(Review.user))
        ).all()
        rows = {review.id: review for review in loaded}
    return AdminPaginatedReviewsOut(
        items=[serialize(rows[rid]) for rid in ids if rid in rows],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=max(1, (total + page_size - 1) // page_size),
    )


def create_review(
    db: Session, actor: User, product_id: int, data: AdminReviewCreate
) -> AdminReviewOut:
    product = db.get(Product, product_id)
    if product is None:
        raise NotFoundError("Product not found")
    review = Review(
        user_id=None,
        product_id=product.id,
        rating=data.rating,
        body=data.body,
        source="admin",
        author_name=data.author_name,
        is_published=data.is_published,
        store_reply=data.store_reply,
        # Explicit backend default: "now" when the administrator omits the date.
        displayed_at=data.displayed_at or datetime.now(UTC),
    )
    db.add(review)
    db.flush()
    cache_invalidation.reviews_changed(db, author_id=review.user_id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_REVIEW,
        event_type="review.admin_created",
        actor=actor,
        target_type="review",
        target_id=review.id,
        details={"product_id": product.id, "rating": review.rating},
    )
    return serialize(review)


def update_review(
    db: Session, actor: User, review_id: int, data: AdminReviewUpdate
) -> AdminReviewOut:
    # The row lock serializes two administrators moderating the same review, and
    # the precondition is compared *after* the lock so the loser sees the winner's
    # committed version instead of the snapshot it opened the editor with (#6).
    review = _lock_review(db, review_id)
    if _utc(review.updated_at) != _utc(data.expected_updated_at):
        raise ConflictError(
            "The review was changed by someone else; reload it and try again"
        )
    provided = data.model_fields_set
    if review.source != "admin" and provided & _CONTENT_FIELDS:
        raise InvalidInputError(
            "Customer review content cannot be edited; only publication, "
            "display date and shop reply are modifiable"
        )
    changed: list[str] = []
    if "author_name" in provided:
        author_name = _required(data.author_name, "author_name")
        if author_name != review.author_name:
            review.author_name = author_name
            changed.append("author_name")
    if "rating" in provided:
        rating = _required(data.rating, "rating")
        if rating != review.rating:
            review.rating = rating
            changed.append("rating")
    if "body" in provided:
        body = _required(data.body, "body")
        if body != review.body:
            review.body = body
            changed.append("body")
    if "displayed_at" in provided:
        displayed_at = _required(data.displayed_at, "displayed_at")
        if displayed_at != review.displayed_at:
            review.displayed_at = displayed_at
            changed.append("displayed_at")
    if "store_reply" in provided and data.store_reply != review.store_reply:
        review.store_reply = data.store_reply
        changed.append("store_reply")
    if (
        "is_published" in provided
        and data.is_published is not None
        and data.is_published != review.is_published
    ):
        review.is_published = data.is_published
        changed.append("is_published")

    if not changed:
        return serialize(review)

    # A real moderation change advances the shared version monotonically (#6).
    social_service.touch_review(db, review)
    # Publication, reply and display-date changes all alter the public listing.
    cache_invalidation.reviews_changed(db, author_id=review.user_id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_REVIEW,
        event_type="review.moderation_changed"
        if "is_published" in changed
        else "review.admin_updated",
        actor=actor,
        target_type="review",
        target_id=review.id,
        details={
            "product_id": review.product_id,
            "changed_fields": changed,
            "is_published": review.is_published,
        },
    )
    return serialize(review)


def delete_review(db: Session, actor: User, review_id: int) -> None:
    review = _load_review(db, review_id)
    snapshot = {
        "product_id": review.product_id,
        "source": review.source,
        "rating": review.rating,
    }
    db.delete(review)
    db.flush()
    cache_invalidation.reviews_changed(db, author_id=review.user_id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_REVIEW,
        event_type="review.admin_deleted",
        actor=actor,
        target_type="review",
        target_id=review_id,
        details=snapshot,
    )
