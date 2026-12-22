"""`delegate_to_analysis`: fixed scope, one failed section never zeroes revenue."""

from __future__ import annotations

import asyncio
from datetime import date
from decimal import Decimal

from app.ai.bao import orchestrator as bao_orchestrator
from app.ai.bao.schemas import (
    AnalysisResult,
    AnalysisTask,
    MetricValue,
    Period,
    ReportFilters,
    SalesOverview,
    Scope,
    ToolResult,
)
from tests.ai.bao.fakes import ctx, deps

PERIOD = Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30))


def test_selected_product_scope_is_preserved_in_the_prompt(monkeypatch) -> None:
    deps_value = deps()
    prompts: list[str] = []

    async def fake_delegate(ctx_value, target, prompt):
        prompts.append(prompt)
        return ToolResult[AnalysisResult](
            status="ok",
            data=AnalysisResult(
                kind="overview",
                overview=SalesOverview(
                    period=PERIOD,
                    granularity="day",
                    metrics=[
                        MetricValue(metric="revenue", value=Decimal(1000), unit="rub")
                    ],
                ),
            ),
        )

    monkeypatch.setattr(bao_orchestrator, "_delegate", fake_delegate)
    result = asyncio.run(
        bao_orchestrator.delegate_to_analysis(
            ctx(deps_value),
            AnalysisTask(kind="performance", goal="этот товар за неделю"),
            scope=Scope(kind="products", product_ids=[42]),
            filters=ReportFilters(period=PERIOD, metric="revenue"),
        )
    )
    assert '"product_ids": [42]' in prompts[0]
    assert result.status == "ok"


def test_failed_section_does_not_zero_the_other_sections() -> None:
    overview = SalesOverview(
        period=PERIOD,
        granularity="day",
        metrics=[MetricValue(metric="revenue", value=Decimal(5000), unit="rub")],
    )
    wrapped = bao_orchestrator._wrap_analysis_result(overview)
    assert wrapped is not None
    assert wrapped.overview is not None
    assert wrapped.overview.metrics[0].value == Decimal(5000)
    assert bao_orchestrator._wrap_analysis_result(object()) is None
