"""Pydantic schemas for favorites and reviews API."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, Field


class FavoriteOut(BaseModel):
    user_id: int
    product_id: int
    product_slug: str
    product_name: str
    created_at: datetime


class FavoriteListOut(BaseModel):
    items: list[FavoriteOut]
    total: int


# ── Reviews ──────────────────────────────────────────────────────────────────


class ReviewOut(BaseModel):
    id: int
    # Administrative reviews have no linked account, so this is nullable.
    user_id: int | None = None
    product_id: int
    rating: int
    body: str
    created_at: datetime
    updated_at: datetime | None = None
    reviewer_name: str
    source: str = "user"
    author_name: str | None = None
    is_published: bool = True
    store_reply: str | None = None
    displayed_at: datetime | None = None


class ReviewCreate(BaseModel):
    rating: int = Field(gt=0, lt=6)
    body: str = Field(min_length=1, max_length=5000)


class ReviewUpdate(BaseModel):
    rating: int | None = Field(default=None, gt=0, lt=6)
    body: str | None = Field(default=None, min_length=1, max_length=5000)


class PaginatedReviewsOut(BaseModel):
    items: list[ReviewOut]
    total: int
    page: int
    page_size: int
    total_pages: int
    average_rating: float


# ── Private profile counters ────────────────────────────────────────────────


class ProfileStatsOut(BaseModel):
    """The three derived counters of one account.

    Deliberately carries no identity field: `GET /profile` merges these numbers
    into freshly authorized account data, so no e-mail, username or other
    personal value can ever be served from the cache.
    """

    order_count: int
    review_count: int
    favorite_count: int


# ── The signed-in account's own reviews ──────────────────────────────────────


class MyReviewProductOut(BaseModel):
    """Product identity of one own review, as the private list renders it.

    Deliberately smaller than `ProductSummaryOut`: this list shows a cover image,
    a category, a name, a current price and a link, not characteristics, ratings
    or filter metadata. The values are the product's current state, not a
    snapshot taken when the review was written.
    """

    id: int
    slug: str
    name: str
    category: str
    price: Decimal
    cover_image_url: str


class MyReviewOut(BaseModel):
    """One review owned by the authenticated account, with its product."""

    id: int
    product_id: int
    rating: int
    body: str
    created_at: datetime
    store_reply: str | None = None
    product: MyReviewProductOut


class PaginatedMyReviewsOut(BaseModel):
    items: list[MyReviewOut]
    total: int
    page: int
    page_size: int
    total_pages: int
