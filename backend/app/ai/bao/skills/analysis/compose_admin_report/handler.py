"""`compose_admin_report` — combine verified analysis results into one report.

Only already registered results are used: nothing is recalculated here and two
overlapping sections are never summed together.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    AdminReport,
    Evidence,
    PeriodComparison,
    ProductPerformance,
    Ref,
    ReportFilters,
    ReportSection,
    SalesOverview,
    Scope,
    ToolResult,
)

SECTION_KINDS: dict[str, str] = {
    "sales_overview": "sales_overview",
    "period_comparison": "period_comparison",
    "product_performance": "product_performance",
    "price_comparison": "price_comparison",
    "assortment_report": "assortment_report",
    "review_analysis": "review_analysis",
}


def _section_data(payload: Any) -> dict[str, Any]:
    if isinstance(payload, SalesOverview):
        return {
            "period": payload.period.model_dump(mode="json"),
            "granularity": payload.granularity,
            "metrics": [item.model_dump(mode="json") for item in payload.metrics],
        }
    if isinstance(payload, PeriodComparison):
        return payload.model_dump(mode="json", exclude={"limitations"})
    if isinstance(payload, ProductPerformance):
        return {
            "period": payload.period.model_dump(mode="json"),
            "granularity": payload.granularity,
            "products": [
                {
                    "product_id": item.product_id,
                    "name": item.name,
                    "totals": [value.model_dump(mode="json") for value in item.totals],
                }
                for item in payload.products
            ],
        }
    if hasattr(payload, "model_dump"):
        dumped = payload.model_dump(
            mode="json", exclude={"limitations", "series", "rows", "items", "themes"}
        )
        return {str(key): value for key, value in dict(dumped).items()}
    return {}


def compose_admin_report(
    ctx: RunContext[BAODeps],
    sections: list[Ref],
    scope: Scope,
    filters: ReportFilters,
) -> ToolResult[AdminReport]:
    """Combine registered analysis results and keep reproducible page filters."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("compose_admin_report")
    if not sections:
        return ToolResult[AdminReport](
            status="needs_input", missing_fields=["sections"]
        )

    limitations: list[str] = []
    report_sections: list[ReportSection] = []
    seen: set[str] = set()
    for ref in sections:
        record = reference_registry.resolve(ref, deps.owner_scope)
        if record is None:
            report_sections.append(
                ReportSection(section="unavailable", status="unavailable", data={})
            )
            limitations.append("one referenced section is unavailable or expired")
            continue
        name = SECTION_KINDS.get(record.kind, record.kind)
        if name in seen:
            limitations.append(f"duplicate section {name} ignored")
            continue
        seen.add(name)
        record_period = record.filters.get("date_from")
        if (
            filters.period is not None
            and record_period
            and record_period != filters.period.date_from.isoformat()
        ):
            limitations.append(f"section {name} was calculated for another period")
        report_sections.append(
            ReportSection(section=name, status="ok", data=_section_data(record.payload))
        )

    data = AdminReport(
        scope=scope,
        filters=filters,
        sections=report_sections,
        limitations=limitations,
    )
    ref = reference_registry.register(
        kind="admin_report",
        owner=deps.owner_scope,
        payload=data,
        filters=filters.model_dump(mode="json", exclude_none=True),
    ).ref
    return ToolResult[AdminReport](
        status="ok"
        if any(section.status == "ok" for section in report_sections)
        else "partial",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="registered analysis results", at=datetime.now(UTC))],
        applied_filters=filters.model_dump(mode="json", exclude_none=True),
        warnings=limitations,
    )


__all__ = ["SECTION_KINDS", "compose_admin_report"]
