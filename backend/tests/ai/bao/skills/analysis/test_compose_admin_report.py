"""`compose_admin_report`: failed section reported, mismatched periods named."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    MetricValue,
    Period,
    ReportFilters,
    SalesOverview,
    Scope,
)
from app.ai.bao.skills.analysis.compose_admin_report.handler import compose_admin_report
from tests.ai.bao.fakes import ctx, deps

NOVEMBER = Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30))
OCTOBER = Period(date_from=date(2026, 10, 1), date_to=date(2026, 10, 31))


def test_unavailable_section_is_reported_and_duplicates_are_not_summed() -> None:
    deps_value = deps()
    overview = SalesOverview(
        period=NOVEMBER,
        granularity="day",
        metrics=[MetricValue(metric="revenue", value=Decimal(1000), unit="rub")],
    )
    first = reference_registry.register(
        kind="sales_overview",
        owner=deps_value.owner_scope,
        payload=overview,
        filters={"date_from": "2026-11-01", "date_to": "2026-11-30"},
    )
    result = compose_admin_report(
        ctx(deps_value),
        sections=[first.ref, first.ref, "ref_expired_or_unknown"],
        scope=Scope(kind="store"),
        filters=ReportFilters(period=NOVEMBER, metric="revenue"),
    )
    names = [section.section for section in result.data.sections]
    assert names.count("sales_overview") == 1
    assert "unavailable" in names
    assert any("duplicate" in limitation for limitation in result.data.limitations)
    assert any("unavailable" in limitation for limitation in result.data.limitations)


def test_period_mismatch_is_explicit() -> None:
    deps_value = deps()
    overview = SalesOverview(
        period=OCTOBER,
        granularity="day",
        metrics=[MetricValue(metric="revenue", value=Decimal(1000), unit="rub")],
    )
    record = reference_registry.register(
        kind="sales_overview",
        owner=deps_value.owner_scope,
        payload=overview,
        filters={"date_from": "2026-10-01", "date_to": "2026-10-31"},
    )
    result = compose_admin_report(
        ctx(deps_value),
        sections=[record.ref],
        scope=Scope(kind="store"),
        filters=ReportFilters(period=NOVEMBER),
    )
    assert any("another period" in limitation for limitation in result.data.limitations)
