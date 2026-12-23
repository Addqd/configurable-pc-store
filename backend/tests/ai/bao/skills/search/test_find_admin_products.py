"""`find_admin_products`: batch ids keep order, missing ids reported, SKU zeros kept."""

from __future__ import annotations

from decimal import Decimal

from app.ai.bao.schemas import Page, ProductFilters, ToolResult
from app.ai.bao.skills.search.find_admin_products.handler import find_admin_products
from app.services import product_admin_service
from tests.ai.bao.fakes import ctx, deps, summary


def test_known_ids_are_one_batch_in_requested_order_without_missing(
    monkeypatch,
) -> None:
    calls: list[list[int]] = []

    def fake_batch(db, ids):
        calls.append(list(ids))
        return [summary(8), summary(1)], []

    monkeypatch.setattr(product_admin_service, "get_products_by_ids", fake_batch)
    deps_value = deps()
    result = find_admin_products(
        ctx(deps_value), product_ids=[8, 1, 8], filters=ProductFilters(), page=Page()
    )
    assert len(calls) == 1
    assert calls[0] == [8, 1]
    assert [item.product_id for item in result.data.items] == [8, 1]
    assert result.status == "ok"
    # The same normalized read is not executed twice in one run.
    find_admin_products(
        ctx(deps_value), product_ids=[8, 1], filters=ProductFilters(), page=Page()
    )
    assert len(calls) == 1


def test_sku_with_leading_zeros_survives_text_search(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_list(db, **kwargs):
        captured.update(kwargs)
        return type(
            "Page",
            (),
            {
                "items": [summary(5, sku="0001", name="Кабель")],
                "total": 1,
                "page": 1,
                "page_size": 20,
                "total_pages": 1,
            },
        )()

    monkeypatch.setattr(product_admin_service, "list_products", fake_list)
    result = find_admin_products(
        ctx(deps()), query="0001", filters=ProductFilters(), page=Page()
    )
    assert captured["q"] == "0001"
    assert result.data.items[0].sku == "0001"
    assert result.data.items[0].price_rub == Decimal("12990.00")


def test_missing_id_in_the_list_is_reported_not_replaced(monkeypatch) -> None:
    monkeypatch.setattr(
        product_admin_service,
        "get_products_by_ids",
        lambda db, ids: ([summary(4)], [99]),
    )
    result = find_admin_products(
        ctx(deps()), product_ids=[4, 99], filters=ProductFilters(), page=Page()
    )
    assert result.status == "partial"
    assert result.data.missing_ids == [99]
    assert [item.product_id for item in result.data.items] == [4]
    assert any("missing_ids" in warning for warning in result.warnings)


def test_empty_result_is_separated_from_an_error(monkeypatch) -> None:
    monkeypatch.setattr(
        product_admin_service,
        "list_products",
        lambda db, **kwargs: type(
            "Page",
            (),
            {"items": [], "total": 0, "page": 1, "page_size": 20, "total_pages": 1},
        )(),
    )
    result = find_admin_products(
        ctx(deps()), query="ничего", filters=ProductFilters(), page=Page()
    )
    assert isinstance(result, ToolResult)
    assert result.status == "empty"
    assert result.data is not None and result.data.items == []
    assert result.refs and result.refs[0].startswith("ref_")
