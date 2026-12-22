"""`inspect_assortment` — low stock, weak sales or gaps in product cards."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    AssortmentReport,
    AssortmentRow,
    AuditKind,
    Evidence,
    Page,
    Period,
    ProductFilters,
    ToolResult,
    total_pages,
)
from app.services import analytics_service

NUMERIC_AUDITS = ("low_stock", "low_sales")


def inspect_assortment(
    ctx: RunContext[BAODeps],
    kind: AuditKind,
    filters: ProductFilters | None = None,
    threshold: int | None = None,
    period: Period | None = None,
    page: Page | None = None,
) -> ToolResult[AssortmentReport]:
    """One bounded selection of the catalog with a full count before pagination."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("inspect_assortment")
    filters = filters or ProductFilters()
    page = page or Page()
    if kind in NUMERIC_AUDITS and (threshold is None or threshold < 0):
        return ToolResult[AssortmentReport](
            status="needs_input",
            missing_fields=["threshold"],
            warnings=["threshold_required"],
        )
    limitations: list[str] = []
    if filters.product_type:
        limitations.append(
            "the product_type filter is not supported by the assortment audit"
        )

    with deps.db_session() as db:
        result = analytics_service.assortment_audit(
            db,
            kind=kind,
            threshold=threshold,
            date_from=period.date_from if period else None,
            date_to=period.date_to if period else None,
            q=filters.q,
            category=filters.category,
            manufacturer=filters.manufacturer,
            active=filters.status,
            page=page.page,
            page_size=page.page_size,
        )

    data = AssortmentReport(
        kind=kind,
        threshold=threshold,
        period=period,
        filters=filters,
        total=result.total,
        rows=[
            AssortmentRow(
                product_id=item.id,
                name=item.name,
                sku=item.sku,
                is_active=item.is_active,
                price_rub=item.price,
                stock_quantity=item.stock_quantity,
                sold_units=item.sold_units,
                revenue_rub=item.revenue,
                detail=item.detail,
            )
            for item in result.items
        ],
        page=result.page,
        page_size=result.page_size,
        total_pages=result.total_pages,
        limitations=limitations,
    )
    applied = {
        "kind": kind,
        "threshold": threshold,
        "date_from": period.date_from.isoformat() if period else None,
        "date_to": period.date_to.isoformat() if period else None,
        "q": filters.q,
        "category": filters.category,
        "manufacturer": filters.manufacturer,
        "status": filters.status,
        "page": page.page,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="assortment_report", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[AssortmentReport](
        status="ok" if data.rows else "empty",
        data=data,
        refs=[ref],
        evidence=[
            Evidence(source="analytics_service.assortment_audit", at=datetime.now(UTC))
        ],
        applied_filters=applied,
        warnings=limitations,
        next_page=page.page + 1 if result.total_pages > page.page else None,
    )


__all__ = ["inspect_assortment", "total_pages"]
