"""`get_product_editor_context` — allowed values, current fields, version and gallery."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    CharacteristicDefinition,
    EditorContext,
    EditorLimits,
    EditorSection,
    Evidence,
    ManufacturerOption,
    ProductTypeOption,
    Ref,
    ToolResult,
    detail_from_admin,
)
from app.services import product_admin_service
from app.services.errors import NotFoundError


def _type_options(options: object) -> list[ProductTypeOption]:
    result: list[ProductTypeOption] = []
    for group in getattr(options, "categories", []) or []:
        for product_type in getattr(group, "product_types", []) or []:
            result.append(
                ProductTypeOption(
                    product_type_id=product_type.id,
                    name=product_type.name,
                    slug=product_type.slug,
                    category_id=group.category.id,
                    category_name=group.category.name,
                    category_slug=group.category.slug,
                )
            )
    return result


def _manufacturer_options(options: object) -> list[ManufacturerOption]:
    return [
        ManufacturerOption(manufacturer_id=item.id, name=item.name, slug=item.slug)
        for item in getattr(options, "manufacturers", []) or []
    ]


def _definitions(definitions: object) -> list[CharacteristicDefinition]:
    result: list[CharacteristicDefinition] = []
    for field in getattr(definitions, "fields", []) or []:
        result.append(
            CharacteristicDefinition(
                definition_id=field.id,
                code=field.code,
                name=field.name,
                data_type=field.data_type,
                editor=field.editor,
                unit=field.unit,
                is_required=bool(field.is_required),
                options=[option.value for option in (field.options or [])],
                limits=field.limits.model_dump(mode="json"),
            )
        )
    return result


def get_product_editor_context(
    ctx: RunContext[BAODeps],
    product_ref: Ref | None = None,
    product_type_id: int | None = None,
    sections: list[EditorSection] | None = None,
) -> ToolResult[EditorContext]:
    """Return the current record, version, allowed values and dictionary definitions."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.write")
    deps.note_tool_call("get_product_editor_context")
    requested: list[EditorSection] = list(
        sections
        or [
            "identity",
            "pricing",
            "stock",
            "characteristics",
            "gallery",
            "publication",
            "options",
        ]
    )

    product_id: int | None = None
    if product_ref:
        record = reference_registry.resolve(product_ref, deps.owner_scope)
        if record is None:
            return ToolResult[EditorContext](
                status="unavailable", warnings=["reference_unavailable"]
            )
        ids = product_ids_of(record.payload)
        product_id = ids[0] if ids else None
        if product_id is None:
            return ToolResult[EditorContext](
                status="unavailable", warnings=["no_product_reference"]
            )

    with deps.db_session() as db:
        options = product_admin_service.form_options(db)
        types = _type_options(options)
        manufacturers = _manufacturer_options(options)
        detail = None
        category_id: int | None = None
        if product_id is not None:
            try:
                admin_detail = product_admin_service.get_product_detail(db, product_id)
            except NotFoundError:
                return ToolResult[EditorContext](
                    status="unavailable", warnings=["product_unavailable"]
                )
            detail = detail_from_admin(admin_detail)
            category_id = admin_detail.category.id
        elif product_type_id is not None:
            matched = next(
                (item for item in types if item.product_type_id == product_type_id),
                None,
            )
            if matched is None:
                return ToolResult[EditorContext](
                    status="needs_input",
                    missing_fields=["product_type_id"],
                    warnings=[f"unknown product_type_id {product_type_id}"],
                )
            category_id = matched.category_id
        definitions = (
            _definitions(
                product_admin_service.characteristic_definitions(db, category_id)
            )
            if category_id is not None
            else []
        )

    context = EditorContext(
        product=detail,
        version=detail.updated_at if detail else None,
        sections=requested,
        product_types=types,
        manufacturers=manufacturers,
        characteristic_definitions=definitions,
        limits=EditorLimits(),
    )
    applied: dict[str, object] = {"sections": requested}
    if product_id is not None:
        applied["product_id"] = product_id
    if category_id is not None:
        applied["category_id"] = category_id
    refs = []
    if detail is not None:
        refs.append(
            reference_registry.register(
                kind="product_detail",
                owner=deps.owner_scope,
                payload=detail,
                filters={"product_id": detail.product.product_id},
            ).ref
        )
    return ToolResult[EditorContext](
        status="ok",
        data=context,
        refs=refs,
        evidence=[Evidence(source="product_admin_service", at=datetime.now(UTC))],
        applied_filters=applied,
    )


__all__ = ["get_product_editor_context"]
