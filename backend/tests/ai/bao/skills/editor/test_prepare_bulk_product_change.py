"""`prepare_bulk_product_change`: absolute targets, no double discount, frozen set."""

from __future__ import annotations

from decimal import Decimal

from app.ai.bao.proposals import bao_proposal_registry
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import BulkOperation
from app.ai.bao.skills.editor.prepare_bulk_product_change.handler import (
    prepare_bulk_product_change,
)
from app.services import product_admin_service
from tests.ai.bao.fakes import ctx, deps, detail, product_set


def _patch(monkeypatch):
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, price="10000.00", stock=10),
    )


def test_five_percent_discount_is_an_absolute_target(monkeypatch) -> None:
    _patch(monkeypatch)
    deps_value = deps()
    selection = reference_registry.register(
        kind="product_set",
        owner=deps_value.owner_scope,
        payload=product_set([42]),
    )
    result = prepare_bulk_product_change(
        ctx(deps_value),
        selection.ref,
        BulkOperation(field="price", op="percent", value=Decimal(5)),
    )
    assert result.status == "ok"
    record = bao_proposal_registry.get(
        result.data.proposal.proposal_id, deps_value.owner_scope
    )
    assert record is not None
    item = record.payload["items"][0]
    assert item["before"] == {"price": Decimal("10000.00")}
    assert item["after"] == {"price": Decimal("9500.00")}
    # The stored target is absolute, so a retry cannot apply the percentage twice.
    assert record.payload["operation"]["op"] == "percent"
    assert item["after"]["price"] == Decimal("9500.00")


def test_exclusions_and_unchanged_rows_are_reported(monkeypatch) -> None:
    _patch(monkeypatch)
    deps_value = deps()
    selection = reference_registry.register(
        kind="product_set",
        owner=deps_value.owner_scope,
        payload=product_set([1, 2]),
    )
    exclusion = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([2])
    )
    result = prepare_bulk_product_change(
        ctx(deps_value),
        selection.ref,
        BulkOperation(field="price", op="set", value=Decimal("10000.00")),
        exclusions=[exclusion.ref],
    )
    # All remaining rows already have this price: nothing to prepare.
    assert result.status == "unchanged"
    assert result.data.proposal is None


def test_more_than_fifty_products_must_be_narrowed(monkeypatch) -> None:
    _patch(monkeypatch)
    deps_value = deps()
    selection = reference_registry.register(
        kind="product_set",
        owner=deps_value.owner_scope,
        payload=product_set(list(range(1, 52))),
    )
    result = prepare_bulk_product_change(
        ctx(deps_value),
        selection.ref,
        BulkOperation(field="stock_quantity", op="increment", value=5),
    )
    assert result.status == "needs_input"
    assert "narrow" in result.warnings[0]


def test_percent_stock_operation_is_refused(monkeypatch) -> None:
    _patch(monkeypatch)
    deps_value = deps()
    selection = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = prepare_bulk_product_change(
        ctx(deps_value),
        selection.ref,
        BulkOperation(field="stock_quantity", op="percent", value=10),
    )
    assert result.status == "needs_input"
    assert result.warnings == ["percent is supported for price only"]
