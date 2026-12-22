"""`get_sales_overview`: month boundary, zero period and the returned granularity."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.schemas import Period
from app.ai.bao.skills.analysis.get_sales_overview.handler import get_sales_overview
from app.schemas.admin_stats import AdminOverviewOut, MonthlyPointOut
from app.services import analytics_service
from tests.ai.bao.fakes import ctx, deps

NOVEMBER = Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30))


def _overview(**kwargs) -> AdminOverviewOut:
    defaults = {
        "date_from": date(2026, 11, 1),
        "date_to": date(2026, 11, 30),
        "granularity": "day",
        "completed_orders": 12,
        "sold_units": 15,
        "revenue": Decimal("150000.00"),
        "review_count": 3,
        "average_rating": 4.5,
        "monthly": [
            MonthlyPointOut(
                month=date(2026, 11, 1),
                orders_count=12,
                units_count=15,
                amount=Decimal("150000.00"),
            )
        ],
    }
    defaults.update(kwargs)
    return AdminOverviewOut(**defaults)


def test_month_boundary_and_requested_metrics(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_overview(db, **kwargs):
        captured.update(kwargs)
        return _overview()

    monkeypatch.setattr(analytics_service, "overview", fake_overview)
    result = get_sales_overview(
        ctx(deps()), NOVEMBER, granularity="month", metrics=["revenue", "sold_units"]
    )
    assert captured == {"date_from": date(2026, 11, 1), "date_to": date(2026, 11, 30)}
    assert [metric.metric for metric in result.data.metrics] == [
        "revenue",
        "sold_units",
    ]
    assert result.data.granularity == "day"
    assert any("granularity" in warning for warning in result.warnings)


def test_zero_period_is_ok_and_stated_as_no_sales(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "overview",
        lambda db, **kwargs: _overview(
            completed_orders=0, sold_units=0, revenue=Decimal(0), monthly=[]
        ),
    )
    result = get_sales_overview(ctx(deps()), NOVEMBER)
    assert result.status == "ok"
    assert any("no recorded sales" in warning for warning in result.warnings)


def test_unsupported_metric_requires_input(monkeypatch) -> None:
    result = get_sales_overview(ctx(deps()), NOVEMBER, metrics=["profit"])  # type: ignore[list-item]
    assert result.status == "needs_input"
    assert result.missing_fields == ["metrics"]
