"""`/api/v1/admin/stats` — dashboard, product table, timeline and comparison.

Every handler below requires the administrator dependency, and FastAPI resolves
dependencies **before** the handler body runs. The role and the account status are
therefore always read from PostgreSQL first; a cache lookup can never authorize a
caller, and an anonymous or non-administrator request never reaches Redis.

Only the response DTOs are cached — never ORM objects, which stay mutable and
session-bound. Every effective date range, filter, sort and pagination value is part
of the cache key.
"""

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import TypeAdapter

from app.api.deps import AdminUserDep, DBSessionDep
from app.core import cache
from app.schemas.admin_stats import (
    AdminComparisonTimelineOut,
    AdminOverviewOut,
    AdminPaginatedProductStatsOut,
    AdminProductStatsDetailOut,
    AdminProductStatsSort,
    AdminReportOut,
)
from app.services import analytics_service as svc
from app.services import cache_policy

router = APIRouter(prefix="/stats", tags=["admin: stats"])

_OVERVIEW_ADAPTER: TypeAdapter[AdminOverviewOut] = TypeAdapter(AdminOverviewOut)
_PRODUCT_STATS_ADAPTER: TypeAdapter[AdminPaginatedProductStatsOut] = TypeAdapter(
    AdminPaginatedProductStatsOut
)
_TIMELINE_ADAPTER: TypeAdapter[AdminComparisonTimelineOut] = TypeAdapter(
    AdminComparisonTimelineOut
)
_PRODUCT_DETAIL_ADAPTER: TypeAdapter[AdminProductStatsDetailOut] = TypeAdapter(
    AdminProductStatsDetailOut
)


@router.get("/overview", response_model=AdminOverviewOut)
def get_overview(
    db: DBSessionDep,
    admin: AdminUserDep,
    date_from: date | None = None,
    date_to: date | None = None,
) -> AdminOverviewOut:
    policy = cache_policy.ADMIN_STATS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.stats_parameters(
            view="overview", date_from=date_from, date_to=date_to
        ),
        ttl=policy.ttl,
        adapter=_OVERVIEW_ADAPTER,
        loader=lambda: svc.overview(db, date_from=date_from, date_to=date_to),
    )


@router.get("/products", response_model=AdminPaginatedProductStatsOut)
def get_product_stats(
    db: DBSessionDep,
    admin: AdminUserDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    q: Annotated[str | None, Query(max_length=120)] = None,
    category: Annotated[str | None, Query(max_length=64)] = None,
    manufacturer: Annotated[str | None, Query(max_length=120)] = None,
    min_rating: Annotated[float | None, Query(ge=0, le=5)] = None,
    max_rating: Annotated[float | None, Query(ge=0, le=5)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    sort: AdminProductStatsSort = "sold_units_desc",
    status_filter: Annotated[
        Literal["all", "active", "inactive"], Query(alias="status")
    ] = "all",
) -> AdminPaginatedProductStatsOut:
    policy = cache_policy.ADMIN_STATS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.stats_parameters(
            view="products",
            page=page,
            page_size=page_size,
            q=cache_policy.normalize_search_term(q),
            category=category,
            manufacturer=manufacturer,
            min_rating=min_rating,
            max_rating=max_rating,
            date_from=date_from,
            date_to=date_to,
            sort=sort,
            status=status_filter,
        ),
        ttl=policy.ttl,
        adapter=_PRODUCT_STATS_ADAPTER,
        eligible=cache_policy.page_eligible(page)
        and (
            q is None
            or cache_policy.search_eligible(
                q, limit=cache_policy.MAX_SEARCH_QUERY_LENGTH
            )
        ),
        loader=lambda: svc.product_stats(
            db,
            page=page,
            page_size=page_size,
            q=q,
            category=category,
            manufacturer=manufacturer,
            min_rating=min_rating,
            max_rating=max_rating,
            date_from=date_from,
            date_to=date_to,
            sort=sort,
            active=status_filter,
        ),
    )


@router.get("/timeline", response_model=AdminComparisonTimelineOut)
def get_comparison_timeline(
    db: DBSessionDep,
    admin: AdminUserDep,
    product_ids: Annotated[list[int], Query(min_length=1, max_length=5)],
    date_from: date | None = None,
    date_to: date | None = None,
) -> AdminComparisonTimelineOut:
    policy = cache_policy.ADMIN_STATS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.stats_parameters(
            view="timeline",
            # The requested series order is part of the response, so it is part
            # of the key instead of being normalised away.
            product_ids=[int(product_id) for product_id in product_ids],
            date_from=date_from,
            date_to=date_to,
        ),
        ttl=policy.ttl,
        adapter=_TIMELINE_ADAPTER,
        loader=lambda: svc.comparison_timeline(
            db, product_ids, date_from=date_from, date_to=date_to
        ),
    )


@router.get("/products/{product_id}", response_model=AdminProductStatsDetailOut)
def get_product_stats_detail(
    product_id: int,
    db: DBSessionDep,
    admin: AdminUserDep,
    date_from: date | None = None,
    date_to: date | None = None,
) -> AdminProductStatsDetailOut:
    policy = cache_policy.ADMIN_STATS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.stats_parameters(
            view="product_detail",
            product_id=int(product_id),
            date_from=date_from,
            date_to=date_to,
        ),
        ttl=policy.ttl,
        adapter=_PRODUCT_DETAIL_ADAPTER,
        loader=lambda: svc.product_stats_detail(
            db, product_id, date_from=date_from, date_to=date_to
        ),
    )


@router.get("/report", response_model=AdminReportOut)
def get_admin_report(
    db: DBSessionDep,
    admin: AdminUserDep,
    section: Annotated[list[str] | None, Query()] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    base_from: date | None = None,
    base_to: date | None = None,
    category: str | None = None,
    manufacturer: str | None = None,
    product_ids: Annotated[list[int] | None, Query()] = None,
    threshold: int | None = None,
    audit_kind: str | None = None,
    metric: str = "revenue",
) -> AdminReportOut:
    """Composed report projection: the same calculations the BAO tools use."""
    result = svc.admin_report(
        db,
        sections=section or ["sales_overview"],
        date_from=date_from,
        date_to=date_to,
        base_from=base_from,
        base_to=base_to,
        category=category,
        manufacturer=manufacturer,
        product_ids=product_ids or [],
        threshold=threshold,
        audit_kind=audit_kind,
        metric=metric,
    )
    return AdminReportOut.model_validate(result)
