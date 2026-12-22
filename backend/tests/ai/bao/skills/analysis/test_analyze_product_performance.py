"""`analyze_product_performance`: one product, five lines, the sixth is not dropped."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.schemas import Period, ProductScope
from app.ai.bao.skills.analysis.analyze_product_performance.handler import (
    analyze_product_performance,
)
from app.schemas.admin_stats import (
    AdminComparisonTimelineOut,
    AdminProductStatOut,
    AdminProductStatsDetailOut,
    AdminProductTimelineOut,
    MonthlyPointOut,
)
from app.services import analytics_service
from tests.ai.bao.fakes import ctx, deps

NOVEMBER = Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30))


def _stat(product_id: int) -> AdminProductStatOut:
    return AdminProductStatOut(
        id=product_id,
        slug=f"p-{product_id}",
        sku=f"SKU-{product_id}",
        name=f"Товар {product_id}",
        category="storage",
        manufacturer="Samsung",
        is_active=True,
        sold_units=3,
        revenue=Decimal("3000.00"),
        orders_count=3,
        review_count=1,
        average_rating=4.5,
    )


def test_single_product_detail_series(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "product_stats_detail",
        lambda db, product_id, **kwargs: AdminProductStatsDetailOut(
            product=_stat(product_id),
            date_from=date(2026, 11, 1),
            date_to=date(2026, 11, 30),
            granularity="day",
            monthly=[
                MonthlyPointOut(
                    month=date(2026, 11, 1),
                    orders_count=3,
                    units_count=3,
                    amount=Decimal("3000.00"),
                )
            ],
        ),
    )
    result = analyze_product_performance(
        ctx(deps()),
        ProductScope(product_ids=[42]),
        NOVEMBER,
        ["revenue", "sold_units"],
        "day",
    )
    assert result.status == "ok"
    assert len(result.data.products) == 1
    assert result.data.products[0].series[0].units_count == 3


def test_sixth_series_is_not_silently_dropped(monkeypatch) -> None:
    result = analyze_product_performance(
        ctx(deps()),
        ProductScope(product_ids=[1, 2, 3, 4, 5, 6]),
        NOVEMBER,
        ["revenue"],
        "day",
    )
    assert result.status == "needs_choice"
    assert result.missing_fields == ["product_ids"]
    assert "more than 5" in result.warnings[0]
    assert result.applied_filters["product_ids"] == [1, 2, 3, 4, 5, 6]


def test_five_lines_are_compared_with_the_shared_axis(monkeypatch) -> None:
    ids = [1, 2, 3, 4, 5]
    monkeypatch.setattr(
        analytics_service,
        "comparison_timeline",
        lambda db, product_ids, **kwargs: AdminComparisonTimelineOut(
            granularity="day",
            series=[
                AdminProductTimelineOut(
                    product_id=pid,
                    name=f"Товар {pid}",
                    sku=f"SKU-{pid}",
                    monthly=[],
                )
                for pid in product_ids
            ],
        ),
    )
    monkeypatch.setattr(
        analytics_service,
        "product_stats_detail",
        lambda db, product_id, **kwargs: AdminProductStatsDetailOut(
            product=_stat(product_id), granularity="day", monthly=[]
        ),
    )
    result = analyze_product_performance(
        ctx(deps()), ProductScope(product_ids=ids), NOVEMBER, ["revenue"], "day"
    )
    assert result.status == "ok"
    assert [item.product_id for item in result.data.products] == ids
    assert any("no recorded sales" in warning for warning in result.warnings)


def test_empty_period_is_reported_as_no_sales(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "product_stats_detail",
        lambda db, product_id, **kwargs: AdminProductStatsDetailOut(
            product=AdminProductStatOut(
                id=product_id,
                slug="p",
                name="Товар",
                category="storage",
                manufacturer="Samsung",
                is_active=True,
            ),
            granularity="month",
            monthly=[],
        ),
    )
    result = analyze_product_performance(
        ctx(deps()), ProductScope(product_ids=[42]), NOVEMBER, ["revenue"], "month"
    )
    assert any("no recorded sales" in warning for warning in result.warnings)
    assert result.data.products[0].totals[0].value == 0
