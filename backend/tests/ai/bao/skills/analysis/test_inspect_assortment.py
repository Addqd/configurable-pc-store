"""`inspect_assortment`: threshold required, zero-sales product present, filters before page."""

from __future__ import annotations

from decimal import Decimal

from app.ai.bao.schemas import Page, ProductFilters
from app.ai.bao.skills.analysis.inspect_assortment.handler import inspect_assortment
from app.schemas.admin_stats import AdminAssortmentReportOut, AdminAssortmentRowOut
from app.services import analytics_service
from tests.ai.bao.fakes import ctx, deps


def test_missing_threshold_asks_for_it(monkeypatch) -> None:
    result = inspect_assortment(
        ctx(deps()), "low_stock", filters=ProductFilters(), page=Page()
    )
    assert result.status == "needs_input"
    assert result.missing_fields == ["threshold"]


def test_product_without_sales_rows_is_included(monkeypatch) -> None:
    deps_value = deps()
    captured: dict[str, object] = {}

    def fake_audit(db, **kwargs):
        captured.update(kwargs)
        return AdminAssortmentReportOut(
            kind="low_sales",
            threshold=5,
            total=1,
            page=1,
            page_size=20,
            total_pages=1,
            items=[
                AdminAssortmentRowOut(
                    id=77,
                    slug="p-77",
                    sku="SKU-77",
                    name="Товар без продаж",
                    category="storage",
                    manufacturer="Samsung",
                    is_active=True,
                    price=Decimal("1000.00"),
                    stock_quantity=4,
                    sold_units=0,
                    revenue=Decimal("0.00"),
                    detail="sold_units=0",
                )
            ],
        )

    monkeypatch.setattr(analytics_service, "assortment_audit", fake_audit)
    result = inspect_assortment(
        ctx(deps_value),
        "low_sales",
        filters=ProductFilters(q="Товар"),
        threshold=5,
        page=Page(),
    )
    assert captured["kind"] == "low_sales"
    assert captured["threshold"] == 5
    assert captured["q"] == "Товар"
    assert result.status == "ok"
    row = result.data.rows[0]
    assert row.product_id == 77
    assert row.sold_units == 0
    assert result.data.total == 1


def test_missing_image_product_is_reported(monkeypatch) -> None:
    monkeypatch.setattr(
        analytics_service,
        "assortment_audit",
        lambda db, **kwargs: AdminAssortmentReportOut(
            kind="missing_images",
            total=1,
            items=[
                AdminAssortmentRowOut(
                    id=5,
                    slug="p-5",
                    name="Товар",
                    category="storage",
                    manufacturer="Samsung",
                    is_active=True,
                    price=Decimal("100.00"),
                    stock_quantity=1,
                    detail="no_images",
                )
            ],
        ),
    )
    result = inspect_assortment(
        ctx(deps()), "missing_images", filters=ProductFilters(), page=Page()
    )
    assert result.data.rows[0].detail == "no_images"
