"""Idempotent favorites, purchase-gated reviews, private profile stats."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from pydantic import TypeAdapter
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core import cache
from app.models import (
    Favorite,
    Order,
    OrderItem,
    Product,
    ProductType,
    Review,
    User,
)
from app.schemas.catalog import FilterOptionsOut, PaginatedProductsOut
from app.schemas.social import ProfileStatsOut
from app.services import cache_invalidation, cache_policy, event_service
from app.services import catalog as catalog_service

_PAGINATED_ADAPTER: TypeAdapter[PaginatedProductsOut] = TypeAdapter(
    PaginatedProductsOut
)
_FILTER_OPTIONS_ADAPTER: TypeAdapter[FilterOptionsOut] = TypeAdapter(FilterOptionsOut)
_PROFILE_STATS_ADAPTER: TypeAdapter[ProfileStatsOut] = TypeAdapter(ProfileStatsOut)


def touch_review(db: Session, review: Review) -> None:
    """Advance `Review.updated_at` monotonically on a real change (#6).

    Shared by the customer's own edit and by administrative moderation: both sides
    use `Review.updated_at` as the optimistic version, so each of them must be able
    to detect a change made by the other. Without this, a customer edit inside the
    same clock tick left the version unchanged and a concurrent administrator's
    stale precondition matched when it should have conflicted.
    """
    previous = review.updated_at
    now = datetime.now(UTC)
    if previous is None:
        review.updated_at = now
    else:
        review.updated_at = max(
            now, previous.astimezone(UTC) + timedelta(microseconds=1)
        )
    db.flush()


def get_favorites(db: Session, user: User) -> list[Favorite]:
    return list(
        db.scalars(
            select(Favorite)
            .where(Favorite.user_id == user.id)
            .options(selectinload(Favorite.product))
            .order_by(Favorite.created_at.desc())
        ).all()
    )


def add_favorite(db: Session, user: User, product_id: int) -> Favorite:
    product = db.get(Product, product_id)
    if not product or not product.is_active:
        raise ValueError("Product not found")
    already_present = db.get(Favorite, (user.id, product_id)) is not None
    db.execute(
        insert(Favorite)
        .values(user_id=user.id, product_id=product_id)
        .on_conflict_do_nothing(index_elements=["user_id", "product_id"])
    )
    favorite = db.get(Favorite, (user.id, product_id))
    if favorite is None:
        raise RuntimeError("Unable to add favorite")
    if not already_present:
        # Adding a favorite the account already has is not a change: no cache
        # churn for a repeated click or a retried request.
        cache_invalidation.favorites_changed(db, user.id)
    return favorite


def remove_favorite(db: Session, user: User, product_id: int) -> None:
    existing = db.get(Favorite, (user.id, product_id))
    if existing is not None:
        db.delete(existing)
        db.flush()
        cache_invalidation.favorites_changed(db, user.id)


def toggle_favorite(db: Session, user: User, product_id: int) -> Favorite:
    # Kept only as a compatibility alias for the POST endpoint. POST means add,
    # never toggle: double clicks/retries must not undo a favorite.
    return add_favorite(db, user, product_id)


def is_favorite(db: Session, user: User, product_id: int) -> bool:
    return db.get(Favorite, (user.id, product_id)) is not None


def _catalog_generation() -> str | None:
    """The public catalog generation a private product-derived result depends on.

    Read *before* the loader so a payload computed before a concurrent commit can
    only be published under the previous generation. `None` means the generation
    is unavailable (for example Redis is down); the caller then bypasses the cache
    instead of reusing an entry it cannot tie to the current catalog.
    """
    return cache.current_generation(cache_policy.CATALOG_PRODUCTS.scope)


def get_favorite_products(
    db: Session,
    user: User,
    page: int = 1,
    page_size: int = 49,
    categories: list[str] | None = None,
    types: list[str] | None = None,
    manufacturers: list[str] | None = None,
    colors: list[str] | None = None,
    sale_only: bool = False,
    sort: str = "newest",
    q: str | None = None,
) -> PaginatedProductsOut:
    """The caller's favorites as complete catalog products.

    The account is taken from the authenticated user object only; there is no
    parameter a client could use to read another account's favorites. The cached
    key carries that id, so two accounts can never share an entry.

    The key is also bound to the public catalog generation: a favorite page renders
    current product prices, characteristics, ratings and activity, so a product
    change must not leave a previous page reachable. Reading the generation before
    the loader guarantees a payload loaded before a concurrent commit can only
    ever be stored under the *old* generation, which the commit makes unreachable.
    """
    policy = cache_policy.USER_FAVORITES
    catalog_generation = _catalog_generation()
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.with_catalog_dependency(
            cache_policy.catalog_list_parameters(
                page=page,
                page_size=page_size,
                categories=categories,
                types=types,
                manufacturers=manufacturers,
                colors=colors,
                sale_only=sale_only,
                sort=sort,
                q=q,
            ),
            catalog_generation,
        ),
        ttl=policy.ttl,
        user_id=user.id,
        adapter=_PAGINATED_ADAPTER,
        eligible=cache_policy.catalog_list_eligible(page=page, q=q)
        and catalog_generation is not None,
        loader=lambda: catalog_service.list_favorite_products(
            db,
            user.id,
            page,
            page_size,
            categories,
            types,
            manufacturers,
            colors,
            sale_only,
            sort,
            q,
        ),
    )


def get_favorite_filter_options(
    db: Session,
    user: User,
    categories: list[str] | None = None,
    types: list[str] | None = None,
    manufacturers: list[str] | None = None,
    colors: list[str] | None = None,
) -> FilterOptionsOut:
    """Filter metadata scoped to the caller's available favorites.

    The categories, types, colors and manufacturers offered are computed from the
    account's favorited product rows, so the key carries the public catalog
    generation exactly like the favorites page itself.
    """
    policy = cache_policy.USER_FAVORITES_FILTERS
    catalog_generation = _catalog_generation()
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.with_catalog_dependency(
            cache_policy.filter_options_parameters(
                categories=categories,
                types=types,
                manufacturers=manufacturers,
                colors=colors,
            ),
            catalog_generation,
        ),
        ttl=policy.ttl,
        user_id=user.id,
        adapter=_FILTER_OPTIONS_ADAPTER,
        eligible=catalog_generation is not None,
        loader=lambda: catalog_service.get_favorite_filter_options(
            db, user.id, categories, types, manufacturers, colors
        ),
    )


# Sorting modes accepted by the public review list. `newest` keeps the historic
# default ordering (publication date, newest first).
REVIEW_SORTS = ("newest", "oldest", "rating")
DEFAULT_REVIEW_SORT = "newest"


def _review_order(sort: str) -> tuple:
    """ORDER BY clauses of one sorting mode, always closed by the review id.

    The id tie-breaker makes the order total, so equal dates or equal ratings can
    never swap places between two page requests and a row is never served twice.
    """
    if sort == "oldest":
        return (Review.displayed_at.asc(), Review.id.asc())
    if sort == "rating":
        return (Review.rating.desc(), Review.displayed_at.desc(), Review.id.desc())
    return (Review.displayed_at.desc(), Review.id.desc())


def get_product_reviews(
    db: Session,
    product_id: int,
    page: int = 1,
    page_size: int = 20,
    sort: str = DEFAULT_REVIEW_SORT,
) -> dict:
    # Public listings only expose published reviews; administrative drafts stay
    # visible to the moderation UI only.
    published = (Review.product_id == product_id, Review.is_published.is_(True))
    total = db.scalar(select(func.count(Review.id)).where(*published)) or 0
    # Sorting happens in the database, before LIMIT/OFFSET: every page is a slice
    # of the same total order.
    rows = list(
        db.scalars(
            select(Review)
            .where(*published)
            .options(selectinload(Review.user))
            .order_by(*_review_order(sort))
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
    )
    avg = db.scalar(select(func.avg(Review.rating)).where(*published))
    return {
        "reviews": rows,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (total + page_size - 1) // page_size),
        "average_rating": float(avg or 0),
    }


def get_my_reviews(
    db: Session,
    user: User,
    page: int = 1,
    page_size: int = 10,
) -> dict:
    """The caller's own reviews, newest submitted first, one page at a time.

    Ownership is part of the SQL statement: the account id comes from the
    authenticated user object and never from a request parameter, so this query
    cannot return another account's reviews. The predicate is exactly the one the
    profile counter uses (`user_id`), which also excludes admin-authored reviews
    because those have no linked account.

    A review is listed for its owner regardless of `is_published`: an owner-scoped
    view is not the public listing, and the profile counter already counts every
    review of the account.

    Ordering is `created_at DESC, id DESC` — the submission instant, with the id as
    a total tie-breaker so equal timestamps can never move between pages — and it is
    applied before `LIMIT/OFFSET` on the same statement the count describes.
    """
    owned = Review.user_id == user.id
    total = db.scalar(select(func.count(Review.id)).where(owned)) or 0
    reviews = list(
        db.scalars(
            select(Review)
            .where(owned)
            .options(
                # Product, type and category in the page statement; images in one
                # extra statement. No query is issued per review.
                joinedload(Review.product)
                .joinedload(Product.product_type)
                .joinedload(ProductType.category),
                joinedload(Review.product).selectinload(Product.images),
            )
            .order_by(Review.created_at.desc(), Review.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
    )
    return {
        "reviews": reviews,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": max(1, (total + page_size - 1) // page_size),
    }


def has_purchased_product(db: Session, user: User, product_id: int) -> bool:
    # Components contained inside a custom build never count as a purchase.
    return (
        db.scalar(
            select(OrderItem.id)
            .join(Order, Order.id == OrderItem.order_id)
            .where(
                Order.user_id == user.id,
                Order.status == "completed_demo",
                OrderItem.product_id == product_id,
                OrderItem.kind == "product",
            )
            .limit(1)
        )
        is not None
    )


def create_review(
    db: Session, user: User, product_id: int, rating: int, body: str
) -> Review:
    if not has_purchased_product(db, user, product_id):
        raise ValueError("A completed purchase of this product is required")
    if get_user_review(db, user, product_id):
        raise ValueError("You already reviewed this product")
    if not body.strip():
        raise ValueError("Review body must not be empty")
    review = Review(
        user_id=user.id, product_id=product_id, rating=rating, body=body.strip()
    )
    db.add(review)
    db.flush()  # PostgreSQL purchase trigger and uniqueness are enforced here.
    db.refresh(review)
    cache_invalidation.reviews_changed(db, author_id=user.id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_REVIEW,
        event_type="review.created",
        actor=user,
        target_type="review",
        target_id=review.id,
        details={"product_id": product_id, "rating": rating},
    )
    return review


def get_user_review(db: Session, user: User, product_id: int) -> Review | None:
    return db.scalar(
        select(Review).where(Review.user_id == user.id, Review.product_id == product_id)
    )


def update_review(
    db: Session,
    review: Review,
    rating: int | None = None,
    body: str | None = None,
    actor: User | None = None,
) -> Review:
    changed = False
    if rating is not None and rating != review.rating:
        review.rating = rating
        changed = True
    if body is not None:
        cleaned = body.strip()
        if not cleaned:
            raise ValueError("Review body must not be empty")
        if cleaned != review.body:
            review.body = cleaned
            changed = True
    if changed:
        touch_review(db, review)
    else:
        db.flush()
    if changed:
        cache_invalidation.reviews_changed(db, author_id=actor.id if actor else None)
        event_service.record_event(
            db,
            category=event_service.CATEGORY_REVIEW,
            event_type="review.updated",
            actor=actor,
            target_type="review",
            target_id=review.id,
            details={"product_id": review.product_id, "rating": review.rating},
        )
    db.refresh(review)
    return review


def delete_review(db: Session, review: Review, actor: User | None = None) -> None:
    snapshot = {"product_id": review.product_id, "rating": review.rating}
    review_id = review.id
    author_id = review.user_id
    db.delete(review)
    db.flush()
    cache_invalidation.reviews_changed(db, author_id=author_id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_REVIEW,
        event_type="review.deleted",
        actor=actor,
        target_type="review",
        target_id=review_id,
        details=snapshot,
    )


def get_profile_stats(db: Session, user: User) -> dict:
    """The three counters of one account, cache-aside and strictly owner-scoped.

    Only derived numbers are cached. The profile's e-mail, username and other
    identity fields are always read from PostgreSQL by the route and merged in,
    so no personal data can ever be served from the cache.

    `favorite_count` only counts active products, so the entry is bound to the
    public catalog generation: deactivating a favorited product refreshes it.
    """
    policy = cache_policy.USER_PROFILE_STATS
    catalog_generation = _catalog_generation()
    stats = cache.cached(
        scope=policy.scope,
        parameters=cache_policy.with_catalog_dependency(
            {"counters": "profile"}, catalog_generation
        ),
        ttl=policy.ttl,
        user_id=user.id,
        adapter=_PROFILE_STATS_ADAPTER,
        eligible=catalog_generation is not None,
        loader=lambda: _profile_stats(db, user),
    )
    return stats.model_dump()


def _profile_stats(db: Session, user: User) -> ProfileStatsOut:
    return ProfileStatsOut(
        order_count=db.scalar(
            select(func.count(Order.id)).where(Order.user_id == user.id)
        )
        or 0,
        review_count=db.scalar(
            select(func.count(Review.id)).where(Review.user_id == user.id)
        )
        or 0,
        favorite_count=db.scalar(
            select(func.count())
            .select_from(Favorite)
            .join(Product, Product.id == Favorite.product_id)
            # The catalog only lists active products, and so does the favorites
            # page: the counter must not include favorites nobody can see.
            .where(Favorite.user_id == user.id, Product.is_active.is_(True))
        )
        or 0,
    )
