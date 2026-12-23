"""`analyze_product_performance` — metrics and time series of 1..5 verified products."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Grain,
    MetricValue,
    Period,
    ProductMetric,
    ProductPerformance,
    ProductScope,
    ProductSeries,
    SeriesPoint,
    ToolResult,
)
from app.services import analytics_service
from app.services.errors import InvalidInputError, NotFoundError

MAX_SERIES = 5


def _totals(stat: Any, metrics: list[str]) -> list[MetricValue]:
    values: list[MetricValue] = []
    for metric in metrics:
        if metric == "revenue":
            values.append(
                MetricValue(metric=metric, value=Decimal(str(stat.revenue)), unit="rub")
            )
        elif metric == "sold_units":
            values.append(
                MetricValue(
                    metric=metric, value=Decimal(int(stat.sold_units)), unit="count"
                )
            )
        elif metric == "review_count":
            values.append(
                MetricValue(
                    metric=metric, value=Decimal(int(stat.review_count)), unit="count"
                )
            )
        else:
            values.append(
                MetricValue(
                    metric=metric,
                    value=Decimal(str(round(float(stat.average_rating), 2))),
                    unit="rating",
                )
            )
    return values


def analyze_product_performance(
    ctx: RunContext[BAODeps],
    scope: ProductScope,
    period: Period,
    metrics: list[ProductMetric] | None = None,
    granularity: Grain = "month",
) -> ToolResult[ProductPerformance]:
    """Revenue, sold units, review count and rating for chosen products over a period."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("analyze_product_performance")
    requested = list(metrics or ["revenue", "sold_units"])
    ids = scope.product_ids
    if len(ids) > MAX_SERIES:
        return ToolResult[ProductPerformance](
            status="needs_choice",
            missing_fields=["product_ids"],
            warnings=[
                f"more than {MAX_SERIES} series requested; choose up to {MAX_SERIES} products"
            ],
            applied_filters={"product_ids": ids},
        )

    products: list[ProductSeries] = []
    limitations: list[str] = []
    actual_granularity: str = granularity
    with deps.db_session() as db:
        try:
            if len(ids) == 1:
                detail = analytics_service.product_stats_detail(
                    db, ids[0], date_from=period.date_from, date_to=period.date_to
                )
                actual_granularity = detail.granularity
                products.append(
                    ProductSeries(
                        product_id=detail.product.id,
                        name=detail.product.name,
                        sku=detail.product.sku,
                        series=[
                            SeriesPoint(
                                bucket=point.month,
                                orders_count=point.orders_count,
                                units_count=point.units_count,
                                amount=point.amount,
                            )
                            for point in detail.monthly
                        ],
                        totals=_totals(detail.product, requested),
                    )
                )
            else:
                timeline = analytics_service.comparison_timeline(
                    db, ids, date_from=period.date_from, date_to=period.date_to
                )
                actual_granularity = timeline.granularity
                for entry in timeline.series:
                    detail = analytics_service.product_stats_detail(
                        db,
                        entry.product_id,
                        date_from=period.date_from,
                        date_to=period.date_to,
                    )
                    products.append(
                        ProductSeries(
                            product_id=entry.product_id,
                            name=entry.name,
                            sku=entry.sku,
                            series=[
                                SeriesPoint(
                                    bucket=point.month,
                                    orders_count=point.orders_count,
                                    units_count=point.units_count,
                                    amount=point.amount,
                                )
                                for point in entry.monthly
                            ],
                            totals=_totals(detail.product, requested),
                        )
                    )
        except NotFoundError:
            return ToolResult[ProductPerformance](
                status="unavailable", warnings=["product_unavailable"]
            )
        except InvalidInputError as error:
            return ToolResult[ProductPerformance](
                status="unavailable", warnings=[str(error)]
            )

    if actual_granularity != granularity:
        limitations.append(
            f"granularity of the returned series is {actual_granularity}, not {granularity}"
        )
    if all(
        not item.series or sum(p.units_count for p in item.series) == 0
        for item in products
    ):
        limitations.append("no recorded sales of the selected products in this period")
    limitations.append(
        "current stock and price are read at request time, not historically"
    )

    data = ProductPerformance(
        period=period,
        granularity=actual_granularity,  # type: ignore[arg-type]
        products=products,
        limitations=limitations,
    )
    applied = {
        "product_ids": ids,
        "date_from": period.date_from.isoformat(),
        "date_to": period.date_to.isoformat(),
        "granularity": actual_granularity,
        "metrics": requested,
    }
    ref = reference_registry.register(
        kind="product_performance",
        owner=deps.owner_scope,
        payload=data,
        filters=applied,
    ).ref
    return ToolResult[ProductPerformance](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="analytics_service", at=datetime.now(UTC))],
        applied_filters=applied,
        warnings=limitations,
    )


__all__ = ["analyze_product_performance"]
