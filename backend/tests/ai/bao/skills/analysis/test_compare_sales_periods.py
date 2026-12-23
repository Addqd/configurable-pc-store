"""`compare_sales_periods`: 0→10, 10→0, February against March, one SKU."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.schemas import Period, Scope
from app.ai.bao.skills.analysis.compare_sales_periods.handler import (
    compare_sales_periods,
)
from app.schemas.admin_stats import AdminOverviewOut
from app.services import analytics_service
from tests.ai.bao.fakes import ctx, deps

FEB = Period(date_from=date(2026, 2, 1), date_to=date(2026, 2, 28))
MAR = Period(date_from=date(2026, 3, 1), date_to=date(2026, 3, 31))


def _overview(units: int, revenue: str) -> AdminOverviewOut:
    return AdminOverviewOut(
        granularity="day",
        completed_orders=units,
        sold_units=units,
        revenue=Decimal(revenue),
        review_count=0,
        average_rating=0.0,
    )


def test_zero_baseline_has_no_percentage(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "overview",
        lambda db, **kwargs: (
            _overview(0, "0")
            if kwargs["date_from"] == FEB.date_from
            else _overview(10, "20000")
        ),
    )
    result = compare_sales_periods(
        ctx(deps()), Scope(kind="store"), FEB, MAR, "sold_units", "month"
    )
    assert result.data.baseline_value == Decimal(0)
    assert result.data.current_value == Decimal(10)
    assert result.data.absolute_change == Decimal(10)
    assert result.data.percent_change is None
    assert "percentage_change_undefined_zero_baseline" in result.data.limitations


def test_falling_to_zero_is_minus_one_hundred_percent(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "overview",
        lambda db, **kwargs: (
            _overview(10, "20000")
            if kwargs["date_from"] == FEB.date_from
            else _overview(0, "0")
        ),
    )
    result = compare_sales_periods(
        ctx(deps()), Scope(kind="store"), FEB, MAR, "sold_units", "month"
    )
    assert result.data.absolute_change == Decimal(-10)
    assert result.data.percent_change == Decimal("-100.00")


def test_different_lengths_report_days_and_per_day(monkeypatch) -> None:
    february = Period(date_from=date(2026, 2, 1), date_to=date(2026, 2, 28))
    march = Period(date_from=date(2026, 3, 1), date_to=date(2026, 3, 31))
    monkeypatch.setattr(
        analytics_service,
        "overview",
        lambda db, **kwargs: (
            _overview(28, "28000")
            if kwargs["date_from"] == february.date_from
            else _overview(31, "31000")
        ),
    )
    result = compare_sales_periods(
        ctx(deps()), Scope(kind="store"), february, march, "sold_units", "month"
    )
    assert any("differ in length" in warning for warning in result.warnings)
    assert "per-day" in result.data.note


def test_one_sku_scope_sums_only_that_product(monkeypatch) -> None:
    from app.schemas.admin_stats import AdminProductStatOut, AdminProductStatsDetailOut

    calls: list[int] = []

    def fake_detail(db, product_id, **kwargs):
        calls.append(product_id)
        return AdminProductStatsDetailOut(
            product=AdminProductStatOut(
                id=product_id,
                slug="ssd",
                name="SSD",
                category="storage",
                manufacturer="Samsung",
                is_active=True,
                sold_units=4,
                revenue=Decimal("40000.00"),
                orders_count=4,
            )
        )

    monkeypatch.setattr(analytics_service, "product_stats_detail", fake_detail)
    result = compare_sales_periods(
        ctx(deps()),
        Scope(kind="products", product_ids=[42]),
        FEB,
        MAR,
        "revenue",
        "month",
    )
    assert calls == [42, 42]
    assert result.data.current_value == Decimal("40000.00")
    assert result.data.absolute_change == Decimal(0)
