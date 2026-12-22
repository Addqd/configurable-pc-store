"""`prepare_admin_navigation`: typed destination, both periods survive, no URL text."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.ai.bao.navigation import ALLOWED_PARAMS, DESTINATIONS, build_navigation
from app.ai.bao.orchestrator import prepare_admin_navigation
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    NavigationAction,
    Period,
    PeriodComparison,
    ProductDetail,
    ReviewSet,
    ToolResult,
)
from tests.ai.bao.fakes import ctx, deps


def test_period_comparison_navigation_carries_both_intervals() -> None:
    deps_value = deps()
    comparison = PeriodComparison(
        metric="revenue",
        unit="rub",
        baseline=Period(date_from=date(2026, 10, 1), date_to=date(2026, 10, 31)),
        current=Period(date_from=date(2026, 11, 1), date_to=date(2026, 11, 30)),
        baseline_value=Decimal(100000),
        current_value=Decimal(120000),
        absolute_change=Decimal(20000),
        percent_change=Decimal("20.00"),
    )
    record = reference_registry.register(
        kind="period_comparison", owner=deps_value.owner_scope, payload=comparison
    )
    result = prepare_admin_navigation(ctx(deps_value), "analytics_report", record.ref)
    assert isinstance(result, ToolResult)
    action = result.data
    assert isinstance(action, NavigationAction)
    assert action.state == "ready"
    assert action.params["date_from"] == "2026-11-01"
    assert action.params["base_from"] == "2026-10-01"
    assert action.params["date_to"] == "2026-11-30"
    assert action.params["base_to"] == "2026-10-31"
    assert "url" not in action.params


def test_product_navigation_uses_sku_and_exact_id_and_never_the_storefront() -> None:
    deps_value = deps()
    record = reference_registry.register(
        kind="product_detail",
        owner=deps_value.owner_scope,
        payload=ProductDetail.model_validate(
            {
                "product": {
                    "product_id": 42,
                    "slug": "product-42",
                    "name": "SSD Samsung 990 PRO 1 ТБ",
                    "sku": "SSD-990-PRO-1TB",
                    "category_slug": "storage",
                    "category_name": "Накопители",
                    "product_type_name": "SSD",
                    "manufacturer_name": "Samsung",
                    "image_url": "/media/product-42.jpg",
                    "price_rub": "12990.00",
                    "stock_quantity": 10,
                    "is_active": True,
                    "on_sale": False,
                    "availability": "in_stock",
                },
                "listed_at": "2026-01-01",
                "updated_at": "2026-01-02T12:00:00Z",
            }
        ),
    )
    action = prepare_admin_navigation(ctx(deps_value), "products", record.ref).data
    assert action is not None
    assert action.destination == "products"
    assert action.params["q"] == "SSD-990-PRO-1TB"
    assert action.params["product_id"] == 42
    assert action.params["status"] == "all"
    assert "/products/" not in str(action.params)


def test_unanswered_reviews_open_the_general_review_list_with_the_filter() -> None:
    deps_value = deps()
    review_set = ReviewSet(items=[], total=40, page=1, page_size=10, total_pages=4)
    record = reference_registry.register(
        kind="review_set",
        owner=deps_value.owner_scope,
        payload=review_set,
        filters={"has_reply": False, "status": "all", "page": 1},
    )
    result = prepare_admin_navigation(ctx(deps_value), "reviews", record.ref)
    action = result.data
    assert action is not None
    assert action.state == "ready"
    assert action.destination == "reviews"
    assert action.params["has_reply"] is False
    assert action.params["page"] == 1
    assert "focus_review_id" not in action.params


def test_one_concrete_review_navigation_targets_the_product_editor() -> None:
    from app.ai.bao.schemas import review_row_from_admin
    from tests.ai.bao.fakes import review_row

    deps_value = deps()
    row = review_row_from_admin(review_row(17, product_id=42))
    review_set = ReviewSet(items=[row], total=1, page=1, page_size=1, total_pages=1)
    record = reference_registry.register(
        kind="review_set",
        owner=deps_value.owner_scope,
        payload=review_set,
        filters={"status": "all", "page": 1},
    )
    action = prepare_admin_navigation(ctx(deps_value), "reviews", record.ref).data
    assert action is not None
    assert action.state == "ready"
    assert action.params["focus_review_id"] == 17
    assert action.params["product_id"] == 42


def test_unsupported_filter_is_unavailable_instead_of_silently_dropped() -> None:
    action = build_navigation("products", {"q": "990", "url": "https://evil.example"})
    assert action.state == "unavailable"
    assert "url" not in action.params
    unknown = build_navigation("admin_panel", {})
    assert unknown.state == "unavailable"
    assert set(DESTINATIONS) == {
        "products",
        "user",
        "reviews",
        "events",
        "analytics_chart",
        "analytics_report",
    }
    assert "product_id" in ALLOWED_PARAMS["products"]
