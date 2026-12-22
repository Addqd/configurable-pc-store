"""Pydantic contracts for sales and review analytics."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel

AdminProductStatsSort = Literal[
    "sold_units_desc",
    "sold_units_asc",
    "revenue_desc",
    "revenue_asc",
    "rating_desc",
    "rating_asc",
    "review_count_desc",
    "review_count_asc",
    "name_asc",
    "name_desc",
    "id_asc",
    "id_desc",
]

#: Time-axis resolution of a timeline. `day` is used when the sales records of a
#: request cover a single calendar month, `month` when they cover several months
#: and `year` when they span more than the monthly bucket cap, so no recorded sale
#: is dropped from the axis.
AdminStatsGranularity = Literal["day", "month", "year"]


class MonthlyPointOut(BaseModel):
    """One time bucket, kept under its historical name for compatibility.

    `month` is the bucket start: the day itself for `day`, the first of the month
    for `month`, and the first of January for `year`.
    """

    month: date
    orders_count: int
    units_count: int
    amount: Decimal


class TopSellingProductOut(BaseModel):
    product_id: int | None = None
    name: str
    sku: str | None = None
    units: int
    amount: Decimal


class TopReviewedProductOut(BaseModel):
    product_id: int
    name: str
    sku: str | None = None
    review_count: int
    average_rating: float


class AdminOverviewOut(BaseModel):
    date_from: date | None = None
    date_to: date | None = None
    granularity: AdminStatsGranularity = "month"
    completed_orders: int
    sold_units: int
    revenue: Decimal
    review_count: int
    average_rating: float
    monthly: list[MonthlyPointOut] = []
    top_products_by_sales: list[TopSellingProductOut] = []
    top_products_by_reviews: list[TopReviewedProductOut] = []


class AdminProductStatOut(BaseModel):
    id: int
    slug: str
    sku: str | None = None
    name: str
    category: str
    manufacturer: str
    is_active: bool
    sold_units: int = 0
    revenue: Decimal = Decimal("0.00")
    orders_count: int = 0
    review_count: int = 0
    average_rating: float = 0.0


class AdminPaginatedProductStatsOut(BaseModel):
    items: list[AdminProductStatOut]
    total: int
    page: int
    page_size: int
    total_pages: int


class RatingBucketOut(BaseModel):
    rating: int
    count: int


class AdminProductStatsDetailOut(BaseModel):
    product: AdminProductStatOut
    date_from: date | None = None
    date_to: date | None = None
    granularity: AdminStatsGranularity = "month"
    monthly: list[MonthlyPointOut] = []
    rating_distribution: list[RatingBucketOut] = []


class AdminProductTimelineOut(BaseModel):
    product_id: int
    name: str
    sku: str | None = None
    monthly: list[MonthlyPointOut] = []


class AdminComparisonTimelineOut(BaseModel):
    date_from: date | None = None
    date_to: date | None = None
    granularity: AdminStatsGranularity = "month"
    series: list[AdminProductTimelineOut] = []


class AdminAssortmentRowOut(BaseModel):
    """One product of an assortment audit (shared by chat and page)."""

    id: int
    slug: str
    sku: str | None = None
    name: str
    category: str
    manufacturer: str
    is_active: bool
    price: Decimal
    stock_quantity: int
    sold_units: int = 0
    revenue: Decimal = Decimal("0.00")
    detail: str = ""


class AdminAssortmentReportOut(BaseModel):
    kind: str
    threshold: int | None = None
    date_from: date | None = None
    date_to: date | None = None
    items: list[AdminAssortmentRowOut] = []
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1


class AdminReportSectionOut(BaseModel):
    """One verified section of a composed report; `unavailable` is explicit."""

    section: str
    status: Literal["ok", "unavailable"]
    data: dict[str, Any] = {}
    reason: str | None = None


class AdminReportOut(BaseModel):
    date_from: str | None = None
    date_to: str | None = None
    base_from: str | None = None
    base_to: str | None = None
    metric: str = "revenue"
    category: str | None = None
    manufacturer: str | None = None
    product_ids: list[int] = []
    sections: list[AdminReportSectionOut] = []
