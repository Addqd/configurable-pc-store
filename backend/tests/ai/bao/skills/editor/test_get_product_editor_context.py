"""`get_product_editor_context`: type change redefines the characteristic dictionary."""

from __future__ import annotations

from types import SimpleNamespace

from app.ai.bao.references import reference_registry
from app.ai.bao.skills.editor.get_product_editor_context.handler import (
    get_product_editor_context,
)
from app.schemas.admin_products import (
    CharacteristicDefinitionOut,
    CharacteristicDefinitionsOut,
    CharacteristicEditorLimitsOut,
    CharacteristicOptionOut,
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
            ),
            SimpleNamespace(
                category=category(2, "gpu", "Видеокарты"),
                product_types=[product_type(9, "Видеокарта", "gpu")],
            ),
        ],
        manufacturers=[SimpleNamespace(id=3, name="Samsung", slug="samsung")],
    )


def _definitions() -> CharacteristicDefinitionsOut:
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
                unit="ГБ",
                sort_order=1,
                is_required=True,
                show_in_short=True,
                show_in_details=True,
                options=[
                    CharacteristicOptionOut(option_id=1, value="512 ГБ"),
                    CharacteristicOptionOut(option_id=2, value="1 ТБ"),
                ],
                limits=CharacteristicEditorLimitsOut(
                    max_selections=1, max_quantity=1, repeatable=False
                ),
            )
        ],
    )


def test_existing_product_context_carries_version_and_allowed_values(
    monkeypatch,
) -> None:
    deps_value = deps()
    monkeypatch.setattr(product_admin_service, "form_options", lambda db: _options())
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id),
    )
    monkeypatch.setattr(
        product_admin_service,
        "characteristic_definitions",
        lambda db, category_id: _definitions(),
    )
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = get_product_editor_context(ctx(deps_value), record.ref)
    assert result.status == "ok"
    data = result.data
    assert data.product is not None and data.product.product.product_id == 42
    assert data.version == detail().updated_at
    assert data.characteristic_definitions[0].options == ["512 ГБ", "1 ТБ"]
    assert data.limits.max_images == 10
    assert any(item.category_id == 2 for item in data.product_types)


def test_dictionary_follows_the_requested_product_type(monkeypatch) -> None:
    monkeypatch.setattr(product_admin_service, "form_options", lambda db: _options())
    seen: list[int] = []

    def fake_definitions(db, category_id):
        seen.append(category_id)
        return _definitions()

    monkeypatch.setattr(
        product_admin_service, "characteristic_definitions", fake_definitions
    )
    result = get_product_editor_context(ctx(deps()), product_type_id=9)
    assert seen == [2]
    assert result.status == "ok"


def test_unknown_product_type_offers_real_options(monkeypatch) -> None:
    monkeypatch.setattr(product_admin_service, "form_options", lambda db: _options())
    result = get_product_editor_context(ctx(deps()), product_type_id=999)
    assert result.status == "needs_input"
    assert result.missing_fields == ["product_type_id"]
