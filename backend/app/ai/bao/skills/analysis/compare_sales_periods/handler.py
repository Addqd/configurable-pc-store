"""`compare_sales_periods` — comparable baseline/current sales comparison."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.routing import is_full_month
from app.ai.bao.schemas import (
    Evidence,
    Grain,
    Period,
    PeriodComparison,
    SalesMetric,
    Scope,
    ToolResult,
)
from app.services import analytics_service
from app.services.errors import InvalidInputError, NotFoundError

SUPPORTED_METRICS: tuple[str, ...] = ("revenue", "completed_orders", "sold_units")


def _scope_value(
    db: object, scope: Scope, period: Period, metric: str
) -> tuple[Decimal, list[str]]:
    limitations: list[str] = []
    if scope.kind == "store":
        summary = analytics_service.overview(
            db,  # type: ignore[arg-type]
            date_from=period.date_from,
            date_to=period.date_to,
        )
        if metric == "revenue":
            return Decimal(summary.revenue), limitations
        if metric == "completed_orders":
            return Decimal(summary.completed_orders), limitations
        return Decimal(summary.sold_units), limitations
    if metric == "completed_orders":
        raise InvalidInputError("completed orders are not aggregated for product scope")
    revenue = Decimal("0.00")
    units = 0
    for product_id in scope.ids:
        detail = analytics_service.product_stats_detail(
            db,  # type: ignore[arg-type]
            product_id,
            date_from=period.date_from,
            date_to=period.date_to,
        )
        revenue += Decimal(detail.product.revenue)
        units += int(detail.product.sold_units)
    limitations.append("store order counts are not summed across products")
    return (revenue if metric == "revenue" else Decimal(units)), limitations


def compare_sales_periods(
    ctx: RunContext[BAODeps],
    scope: Scope,
    baseline: Period,
    current: Period,
    metric: SalesMetric,
    granularity: Grain = "month",
) -> ToolResult[PeriodComparison]:
    """Compare two intervals of the same scope and units (current minus baseline)."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("compare_sales_periods")
    if metric not in SUPPORTED_METRICS:
        return ToolResult[PeriodComparison](
            status="needs_input", missing_fields=["metric"]
        )

    limitations: list[str] = []
    with deps.db_session() as db:
        try:
            base_value, base_limits = _scope_value(db, scope, baseline, metric)
            current_value, current_limits = _scope_value(db, scope, current, metric)
        except InvalidInputError as error:
            return ToolResult[PeriodComparison](
                status="unavailable", warnings=[str(error)]
            )
        except NotFoundError:
            return ToolResult[PeriodComparison](
                status="unavailable", warnings=["product_unavailable"]
            )
    limitations.extend(base_limits)
    limitations.extend(limit for limit in current_limits if limit not in limitations)

    change = current_value - base_value
    percent: Decimal | None = None
    note = ""
    if base_value == 0:
        note = "baseline is zero; the percentage change is undefined"
        limitations.append("percentage_change_undefined_zero_baseline")
    else:
        percent = (change / base_value * 100).quantize(Decimal("0.01"))
    if baseline.days != current.days:
        limitations.append(
            f"periods differ in length: baseline {baseline.days} days, current {current.days} days"
        )
        note = (note + " " if note else "") + (
            f"per-day averages: baseline {round(base_value / baseline.days, 2)}, "
            f"current {round(current_value / current.days, 2)}"
        )
    if not is_full_month(current) and is_full_month(baseline):
        limitations.append(
            "current period is incomplete compared with the full baseline month"
        )
    unit = "rub" if metric == "revenue" else "count"
    data = PeriodComparison(
        metric=metric,
        unit=unit,  # type: ignore[arg-type]
        baseline=baseline,
        current=current,
        baseline_value=base_value,
        current_value=current_value,
        absolute_change=change,
        percent_change=percent,
        note=note,
        limitations=limitations,
    )
    applied = {
        "scope": scope.kind,
        "product_ids": scope.ids or None,
        "metric": metric,
        "date_from": current.date_from.isoformat(),
        "date_to": current.date_to.isoformat(),
        "base_from": baseline.date_from.isoformat(),
        "base_to": baseline.date_to.isoformat(),
        "granularity": granularity,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="period_comparison", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[PeriodComparison](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="analytics_service.overview", at=datetime.now(UTC))],
        applied_filters=applied,
        warnings=limitations,
    )


__all__ = ["compare_sales_periods"]
