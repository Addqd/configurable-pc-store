"""`prepare_product_change`: universal fields, defaults on creation, gallery preserved."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

from app.ai.bao.proposals import bao_proposal_registry
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import ProductDelta
from app.ai.bao.skills.editor.prepare_product_change.handler import (
    prepare_product_change,
)
from app.schemas.admin_products import (
    CharacteristicDefinitionsOut,
)
from app.services import product_admin_service
from tests.ai.bao.fakes import (
    category,
    ctx,
    deps,
    detail,
    product_set,
    product_type,
)


def _options():
    return SimpleNamespace(
        categories=[
            SimpleNamespace(
                category=category(1, "storage", "Накопители"),
                product_types=[product_type(5, "SSD", "ssd")],
            )
        ],
        manufacturers=[SimpleNamespace(id=3, name="Samsung", slug="samsung")],
    )


def _defs() -> CharacteristicDefinitionsOut:
    return CharacteristicDefinitionsOut(
        category_id=1, category_name="Накопители", fields=[]
    )


def _patch_product(monkeypatch, product_detail=None):
    monkeypatch.setattr(product_admin_service, "form_options", lambda db: _options())
    monkeypatch.setattr(
        product_admin_service,
        "characteristic_definitions",
        lambda db, category_id: _defs(),
    )
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: product_detail or detail(product_id),
    )


def _image(image_id: int, order: int) -> SimpleNamespace:
    return SimpleNamespace(
        id=image_id,
        url=f"/media/{image_id}.jpg",
        alt_text=None,
        sort_order=order,
        is_cover=order == 0,
    )


def test_creation_without_sku_uses_the_standard_generator(monkeypatch) -> None:
    _patch_product(monkeypatch)
    result = prepare_product_change(
        ctx(deps()),
        "create",
        fields=ProductDelta(
            name="SSD новый",
            product_type_id=5,
            manufacturer_id=3,
            price=Decimal("9990.00"),
        ),
    )
    assert result.status == "ok"
    proposal = result.data.proposal
    assert proposal is not None
    assert proposal.operation == "product.create"
    assert proposal.state == "ready"
    changes = {change.field: change for change in proposal.changes}
    assert "sku" not in changes
    assert changes["stock_quantity"].after == 0
    assert changes["is_active"].after is True
    record = bao_proposal_registry.get(proposal.proposal_id, "admin:7")
    assert record is not None
    assert "sku" not in record.payload["product"]


def test_missing_required_creation_fields_are_asked_together(monkeypatch) -> None:
    _patch_product(monkeypatch)
    result = prepare_product_change(
        ctx(deps()), "create", fields=ProductDelta(name="SSD")
    )
    assert result.status == "needs_input"
    assert set(result.missing_fields) == {"product_type_id", "manufacturer_id", "price"}


def test_single_price_change_keeps_every_other_field_and_gallery(monkeypatch) -> None:
    _patch_product(monkeypatch, detail(42, images=[_image(7, 0), _image(8, 1)]))
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = prepare_product_change(
        ctx(deps_value),
        "update",
        product_ref=record.ref,
        fields=ProductDelta(price=Decimal("11990.00")),
    )
    assert result.status == "ok"
    proposal = result.data.proposal
    assert proposal.operation == "product.update"
    assert [change.field for change in proposal.changes] == ["price"]
    stored = bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)
    assert stored is not None
    after = stored.after["product:42"]
    assert after["price"] == Decimal("11990.00")
    assert after["stock_quantity"] == 10
    assert after["description"] == "Описание"
    assert "gallery" not in after


def test_unchanged_values_produce_no_new_proposal(monkeypatch) -> None:
    _patch_product(monkeypatch)
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = prepare_product_change(
        ctx(deps_value),
        "update",
        product_ref=record.ref,
        fields=ProductDelta(price=Decimal("12990.00")),
    )
    assert result.status == "unchanged"
    assert result.data.proposal is None


def test_unknown_characteristic_value_requires_choice(monkeypatch) -> None:
    _patch_product(monkeypatch)
    from app.schemas.admin_products import (
        CharacteristicDefinitionOut,
        CharacteristicEditorLimitsOut,
        CharacteristicOptionOut,
    )

    def fake_defs(db, category_id):
        return CharacteristicDefinitionsOut(
            category_id=1,
            category_name="Накопители",
            fields=[
                CharacteristicDefinitionOut(
                    id=11,
                    code="capacity",
                    name="Объём",
                    data_type="string",
                    editor="select",
                    sort_order=1,
                    is_required=False,
                    show_in_short=False,
                    show_in_details=True,
                    options=[CharacteristicOptionOut(option_id=1, value="1 ТБ")],
                    limits=CharacteristicEditorLimitsOut(
                        max_selections=1, max_quantity=1, repeatable=False
                    ),
                )
            ],
        )

    monkeypatch.setattr(product_admin_service, "characteristic_definitions", fake_defs)
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = prepare_product_change(
        ctx(deps_value),
        "update",
        product_ref=record.ref,
        fields=ProductDelta(characteristics={"capacity": ["3 ТБ"]}),
    )
    assert result.status == "needs_input"
    assert any(
        "unknown_characteristic_values" in warning for warning in result.warnings
    )
