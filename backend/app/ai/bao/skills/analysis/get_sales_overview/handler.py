"""`get_sales_overview` — store sales summary for a fixed period."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Grain,
    MetricValue,
    Period,
    SalesMetric,
    SalesOverview,
    Scope,
    SeriesPoint,
    ToolResult,
)
from app.services import analytics_service

SUPPORTED_METRICS: tuple[str, ...] = ("revenue", "completed_orders", "sold_units")


def metric_value(
    metric: str, *, revenue: object, orders: int, units: int
) -> MetricValue:
    if metric == "revenue":
        return MetricValue(metric=metric, value=revenue, unit="rub")  # type: ignore[arg-type]
    if metric == "completed_orders":
        return MetricValue(metric=metric, value=Decimal(orders), unit="count")
    return MetricValue(metric=metric, value=Decimal(units), unit="count")


def get_sales_overview(
    ctx: RunContext[BAODeps],
    period: Period,
    granularity: Grain = "month",
    metrics: list[SalesMetric] | None = None,
) -> ToolResult[SalesOverview]:
    """Revenue, sold units and completed orders of the store for one period."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("get_sales_overview")
    requested = [
        metric for metric in (metrics or ["revenue", "completed_orders", "sold_units"])
    ]
    unknown = [metric for metric in requested if metric not in SUPPORTED_METRICS]
    if unknown:
        return ToolResult[SalesOverview](
            status="needs_input",
            missing_fields=["metrics"],
            warnings=[f"unsupported_metrics: {unknown}"],
        )

    with deps.db_session() as db:
        summary = analytics_service.overview(
            db, date_from=period.date_from, date_to=period.date_to
        )

    values = [
        metric_value(
            metric,
            revenue=summary.revenue,
            orders=summary.completed_orders,
            units=summary.sold_units,
        )
        for metric in requested
    ]
    limitations: list[str] = []
    if summary.granularity != granularity:
        limitations.append(
            f"granularity of the returned series is {summary.granularity}, not {granularity}"
        )
    if summary.sold_units == 0:
        limitations.append("no recorded sales in this period")
    data = SalesOverview(
        period=period,
        granularity=summary.granularity,
        metrics=values,
        series=[
            SeriesPoint(
                bucket=point.month,
                orders_count=point.orders_count,
                units_count=point.units_count,
                amount=point.amount,
            )
            for point in summary.monthly
        ],
        scope=Scope(kind="store"),
        limitations=limitations,
    )
    applied = {
        "date_from": period.date_from.isoformat(),
        "date_to": period.date_to.isoformat(),
        "granularity": summary.granularity,
        "metrics": requested,
    }
    ref = reference_registry.register(
        kind="sales_overview", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[SalesOverview](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="analytics_service.overview", at=datetime.now(UTC))],
        applied_filters=applied,
        warnings=limitations,
    )


__all__ = ["get_sales_overview", "metric_value"]
