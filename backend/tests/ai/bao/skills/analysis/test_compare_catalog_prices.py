"""`compare_catalog_prices`: current basis, realized average with no sales, no changes."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import Period
from app.ai.bao.skills.analysis.compare_catalog_prices.handler import (
    compare_catalog_prices,
)
from app.schemas.admin_stats import AdminProductStatOut, AdminProductStatsDetailOut
from app.services import analytics_service, product_admin_service
from tests.ai.bao.fakes import ctx, deps, product_set, summary


def _refs(deps_value, ids):
    out = []
    for product_id in ids:
        record = reference_registry.register(
            kind="product_set",
            owner=deps_value.owner_scope,
            payload=product_set([product_id]),
        )
        out.append(record.ref)
    return out


def test_current_prices_and_markdown_product(monkeypatch) -> None:
    deps_value = deps()
    refs = _refs(deps_value, [1, 2])
    monkeypatch.setattr(
        product_admin_service,
        "get_products_by_ids",
        lambda db, ids: (
            [
                summary(1, price="10000.00"),
                summary(2, price="8000.00", stock=0),
            ],
            [],
        ),
    )
    result = compare_catalog_prices(ctx(deps_value), refs, basis="current")
    assert result.status == "ok"
    rows = {row.product_id: row for row in result.data.rows}
    assert rows[1].price_rub == Decimal("10000.00")
    assert rows[2].price_rub == Decimal("8000.00")
    assert result.data.cheapest_product_id == 2
    assert result.data.spread_rub == Decimal("2000.00")
    assert result.data.basis == "current"


def test_realized_average_needs_sales(monkeypatch) -> None:
    deps_value = deps()
    refs = _refs(deps_value, [1, 2])
    monkeypatch.setattr(
        product_admin_service,
        "get_products_by_ids",
        lambda db, ids: ([summary(1), summary(2)], []),
    )
    monkeypatch.setattr(
        analytics_service,
        "product_stats_detail",
        lambda db, product_id, **kwargs: AdminProductStatsDetailOut(
            product=AdminProductStatOut(
                id=product_id,
                slug=f"p-{product_id}",
                name="Товар",
                category="storage",
                manufacturer="Samsung",
                is_active=True,
                sold_units=2 if product_id == 1 else 0,
                revenue=Decimal("20000.00") if product_id == 1 else Decimal(0),
            )
        ),
    )
    result = compare_catalog_prices(
        ctx(deps_value),
        refs,
        basis="realized_average",
        period=Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30)),
    )
    rows = {row.product_id: row for row in result.data.rows}
    assert rows[1].price_rub == Decimal("10000.00")
    assert rows[2].price_rub is None
    assert rows[2].note == "no sales in the period"
    assert result.data.spread_rub is None
