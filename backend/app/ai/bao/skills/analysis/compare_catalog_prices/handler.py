"""`compare_catalog_prices` — current or realized average prices of chosen products."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Period,
    PriceBasis,
    PriceComparison,
    PriceRow,
    Ref,
    ToolResult,
)
from app.services import analytics_service, product_admin_service
from app.services.errors import NotFoundError


def compare_catalog_prices(
    ctx: RunContext[BAODeps],
    product_refs: list[Ref],
    basis: PriceBasis = "current",
    period: Period | None = None,
) -> ToolResult[PriceComparison]:
    """Compare prices on one basis only; never mixes current and realized averages."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("compare_catalog_prices")
    ids: list[int] = []
    for ref in product_refs:
        record = reference_registry.resolve(ref, deps.owner_scope)
        if record is None:
            return ToolResult[PriceComparison](
                status="unavailable", warnings=["reference_unavailable"]
            )
        for product_id in product_ids_of(record.payload):
            if product_id not in ids:
                ids.append(product_id)
    if not ids:
        return ToolResult[PriceComparison](
            status="needs_input", missing_fields=["product_refs"]
        )

    rows: list[PriceRow] = []
    limitations: list[str] = []
    with deps.db_session() as db:
        cards, _missing = product_admin_service.get_products_by_ids(db, ids)
        by_id = {card.id: card for card in cards}
        for product_id in ids:
            card = by_id.get(product_id)
            if card is None:
                limitations.append(f"product {product_id} is unavailable")
                continue
            if basis == "current":
                rows.append(
                    PriceRow(
                        product_id=card.id,
                        name=card.name,
                        sku=card.sku,
                        basis=basis,
                        price_rub=Decimal(card.price),
                        note="" if card.is_active else "inactive",
                    )
                )
                continue
            try:
                detail = analytics_service.product_stats_detail(
                    db,
                    product_id,
                    date_from=period.date_from if period else None,
                    date_to=period.date_to if period else None,
                )
            except NotFoundError:
                limitations.append(f"product {product_id} is unavailable")
                continue
            units = int(detail.product.sold_units)
            revenue = Decimal(detail.product.revenue)
            average = (revenue / units).quantize(Decimal("0.01")) if units > 0 else None
            rows.append(
                PriceRow(
                    product_id=card.id,
                    name=card.name,
                    sku=card.sku,
                    basis=basis,
                    price_rub=average,
                    units_sold=units,
                    revenue_rub=revenue,
                    note="" if average is not None else "no sales in the period",
                )
            )
    prices = [row.price_rub for row in rows if row.price_rub is not None]
    cheapest = min(
        (row for row in rows if row.price_rub is not None),
        key=lambda row: row.price_rub or Decimal(0),
        default=None,
    )
    expensive = max(
        (row for row in rows if row.price_rub is not None),
        key=lambda row: row.price_rub or Decimal(0),
        default=None,
    )
    spread = (max(prices) - min(prices)) if len(prices) >= 2 else None
    data = PriceComparison(
        basis=basis,
        rows=rows,
        cheapest_product_id=cheapest.product_id if cheapest else None,
        most_expensive_product_id=expensive.product_id if expensive else None,
        spread_rub=spread,
        limitations=limitations,
    )
    applied = {
        "product_ids": ids,
        "basis": basis,
        "date_from": period.date_from.isoformat() if period else None,
        "date_to": period.date_to.isoformat() if period else None,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="price_comparison", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[PriceComparison](
        status="ok" if rows else "empty",
        data=data,
        refs=[ref],
        evidence=[
            Evidence(
                source="product_admin_service/analytics_service", at=datetime.now(UTC)
            )
        ],
        applied_filters=applied,
        warnings=limitations,
    )


__all__ = ["compare_catalog_prices"]
