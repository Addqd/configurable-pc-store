"""Versioned, owner-scoped favorites, purchase-gated reviews, and profile."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import TypeAdapter
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.catalog import _list as _csv_slugs
from app.api.deps import get_current_user
from app.core import cache
from app.db.session import get_db_session
from app.models import Product, Review, User
from app.schemas.catalog import FilterOptionsOut, PaginatedProductsOut
from app.schemas.social import (
    FavoriteListOut,
    FavoriteOut,
    MyReviewOut,
    MyReviewProductOut,
    PaginatedMyReviewsOut,
    PaginatedReviewsOut,
    ReviewCreate,
    ReviewOut,
    ReviewUpdate,
)
from app.services import cache_policy
from app.services import catalog as catalog_service
from app.services import social_service as svc

router = APIRouter(prefix="/api/v1", tags=["social"])

_PAGINATED_REVIEWS_ADAPTER: TypeAdapter[PaginatedReviewsOut] = TypeAdapter(
    PaginatedReviewsOut
)

# Same sorting vocabulary as the public catalog: a favorites page and a catalog page
# must never mean different things by the same `sort` value.
SORT = "^(newest|oldest|rating_high|rating_low|price_asc|price_desc)$"


def _favorite(fav) -> FavoriteOut:
    return FavoriteOut(
        user_id=fav.user_id,
        product_id=fav.product_id,
        product_slug=fav.product.slug if fav.product else "",
        product_name=fav.product.name if fav.product else "",
        created_at=fav.created_at,
    )


def _review(r: Review) -> ReviewOut:
    if r.source == "admin":
        reviewer_name = r.author_name or "Anonymous"
    elif r.user is not None:
        reviewer_name = r.user.display_name
    else:
        reviewer_name = "Anonymous"
    return ReviewOut(
        id=r.id,
        user_id=r.user_id,
        product_id=r.product_id,
        rating=r.rating,
        body=r.body,
        created_at=r.created_at,
        updated_at=r.updated_at,
        reviewer_name=reviewer_name,
        source=r.source,
        author_name=r.author_name,
        is_published=r.is_published,
        store_reply=r.store_reply,
        displayed_at=r.displayed_at,
    )


def _my_review(r: Review) -> MyReviewOut:
    """One own review with the product's current identity and cover image."""
    product = r.product
    return MyReviewOut(
        id=r.id,
        product_id=r.product_id,
        rating=r.rating,
        body=r.body,
        created_at=r.created_at,
        store_reply=r.store_reply,
        product=MyReviewProductOut(
            id=product.id,
            slug=product.slug,
            name=product.name,
            category=product.product_type.category.name,
            price=product.price,
            # The catalog's own cover rule, so this list can never disagree with
            # the product card about which image is the main one.
            cover_image_url=catalog_service.cover_image_url(product),
        ),
    )


@router.get("/favorites", response_model=FavoriteListOut)
def get_favorites(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> FavoriteListOut:
    favorites = svc.get_favorites(db, current_user)
    return FavoriteListOut(
        items=[_favorite(fav) for fav in favorites], total=len(favorites)
    )


@router.post("/favorites/{product_id}", response_model=FavoriteOut)
def add_favorite(
    product_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> FavoriteOut:
    try:
        return _favorite(svc.add_favorite(db, current_user, product_id))
    except ValueError:
        raise HTTPException(status_code=404, detail="Product not found") from None


@router.get("/favorites/products", response_model=PaginatedProductsOut)
def get_favorite_products(
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=49)] = 49,
    q: Annotated[str | None, Query(max_length=120)] = None,
    categories: str | None = None,
    types: str | None = None,
    manufacturers: str | None = None,
    colors: str | None = None,
    sale: bool = False,
    sort: Annotated[str, Query(pattern=SORT)] = "newest",
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> PaginatedProductsOut:
    """Complete catalog products the authenticated account favorited.

    The account comes from the bearer token only; no request parameter can select
    another account's favorites. The literal path is declared before
    `/favorites/{product_id}` so `products` is never parsed as a product id.
    """
    return svc.get_favorite_products(
        db,
        current_user,
        page,
        page_size,
        _csv_slugs(categories),
        _csv_slugs(types),
        _csv_slugs(manufacturers),
        _csv_slugs(colors),
        sale,
        sort,
        q,
    )


@router.get("/favorites/filters", response_model=FilterOptionsOut)
def get_favorite_filter_options(
    categories: str | None = None,
    types: str | None = None,
    manufacturers: str | None = None,
    colors: str | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> FilterOptionsOut:
    """Filter options that actually occur in the caller's favorites."""
    return svc.get_favorite_filter_options(
        db,
        current_user,
        _csv_slugs(categories),
        _csv_slugs(types),
        _csv_slugs(manufacturers),
        _csv_slugs(colors),
    )


@router.delete("/favorites/{product_id}", status_code=204)
def remove_favorite(
    product_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> None:
    svc.remove_favorite(db, current_user, product_id)


@router.get("/favorites/{product_id}/is_favorited")
def is_favorited(
    product_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> dict:
    return {"is_favorited": svc.is_favorite(db, current_user, product_id)}


@router.get("/products/{product_id}/reviews", response_model=PaginatedReviewsOut)
def get_product_reviews(
    product_id: int,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=50),
    sort: str = Query(
        default=svc.DEFAULT_REVIEW_SORT, pattern="^(newest|oldest|rating)$"
    ),
    db: Session = Depends(get_db_session, scope="function"),
) -> PaginatedReviewsOut:
    # The product's current existence is checked against PostgreSQL first: an
    # unknown or deactivated product must stay a 404 and must never be answered
    # from a cached page.
    if db.get(Product, product_id) is None:
        raise HTTPException(status_code=404, detail="Product not found")
    policy = cache_policy.REVIEWS_PUBLIC
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.reviews_parameters(
            product_id=product_id, page=page, page_size=page_size, sort=sort
        ),
        ttl=policy.ttl,
        adapter=_PAGINATED_REVIEWS_ADAPTER,
        loader=lambda: _published_reviews(db, product_id, page, page_size, sort),
    )


def _published_reviews(
    db: Session, product_id: int, page: int, page_size: int, sort: str
) -> PaginatedReviewsOut:
    """One page of published reviews as the public contract serializes it."""
    result = svc.get_product_reviews(db, product_id, page, page_size, sort)
    return PaginatedReviewsOut(
        items=[_review(r) for r in result["reviews"]],
        total=result["total"],
        page=result["page"],
        page_size=result["page_size"],
        total_pages=result["total_pages"],
        average_rating=result["average_rating"],
    )


@router.post(
    "/products/{product_id}/reviews", response_model=ReviewOut, status_code=201
)
def create_review(
    product_id: int,
    body: ReviewCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> ReviewOut:
    if db.get(Product, product_id) is None:
        raise HTTPException(status_code=404, detail="Product not found")
    try:
        return _review(
            svc.create_review(db, current_user, product_id, body.rating, body.body)
        )
    except ValueError as exc:
        message = str(exc)
        code = (
            409
            if "already" in message.lower()
            else 403
            if "purchase" in message.lower()
            else 422
        )
        raise HTTPException(status_code=code, detail=message) from exc
    except IntegrityError:
        # DB trigger or UNIQUE guard. Never report arbitrary SQL failures as success.
        raise HTTPException(
            status_code=409, detail="Review not allowed or already exists"
        ) from None


@router.get("/products/{product_id}/reviews/my", response_model=ReviewOut | None)
def get_my_review(
    product_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> ReviewOut | None:
    review = svc.get_user_review(db, current_user, product_id)
    return _review(review) if review else None


@router.patch("/products/{product_id}/reviews", response_model=ReviewOut)
def update_review(
    product_id: int,
    body: ReviewUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> ReviewOut:
    review = svc.get_user_review(db, current_user, product_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Review not found")
    try:
        return _review(
            svc.update_review(db, review, body.rating, body.body, current_user)
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.delete("/products/{product_id}/reviews", status_code=204)
def delete_review(
    product_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> None:
    review = svc.get_user_review(db, current_user, product_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Review not found")
    svc.delete_review(db, review, current_user)


@router.get("/profile/reviews", response_model=PaginatedMyReviewsOut)
def get_my_reviews(
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=50)] = 10,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> PaginatedMyReviewsOut:
    """Every review of the authenticated account, newest submitted first.

    The account comes from the bearer token only, so no parameter can select
    another account's reviews. Each item carries the current product identity
    (slug, name, category, price, cover image) so the list never has to fetch a
    product per review.
    """
    result = svc.get_my_reviews(db, current_user, page, page_size)
    return PaginatedMyReviewsOut(
        items=[_my_review(review) for review in result["reviews"]],
        total=result["total"],
        page=result["page"],
        page_size=result["page_size"],
        total_pages=result["total_pages"],
    )


@router.get("/profile")
def get_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> dict:
    result = {
        "id": current_user.id,
        "email": current_user.email,
        "username": current_user.username,
        "display_name": current_user.display_name,
        "avatar_url": current_user.avatar_url,
        "created_at": current_user.created_at.isoformat()
        if current_user.created_at
        else None,
        "updated_at": current_user.updated_at.isoformat()
        if current_user.updated_at
        else None,
    }
    result.update(svc.get_profile_stats(db, current_user))
    return result
