"""`prepare_product_change` — prepare creation or any allowed field change of one product.

Nothing is written here: the handler validates the exact target against the real
administrative schemas, computes the inverse values and registers a proposal.
The server applies it only after the administrator clicks the action.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import ValidationError
from pydantic_ai import RunContext

from app.ai.bao.attachments import attachment_store
from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.proposal_state import build_changes, unflatten_fields
from app.ai.bao.proposals import (
    ProposalAttachmentUnavailableError,
    ProposalCapacityExceededError,
    product_field_values,
    product_update_model,
    register_proposal_with_attachments,
    resolve_characteristic_values,
)
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    EditResult,
    Evidence,
    ProductDelta,
    ProposalTarget,
    Ref,
    ToolResult,
)
from app.schemas.admin_products import (
    AdminProductCreate,
)
from app.services import product_admin_service
from app.services.errors import NotFoundError

NULLABLE_CLEARABLE = ("color", "graphics_chip_brand", "sku")
SCALAR_FIELDS = (
    "name",
    "sku",
    "slug",
    "product_type_id",
    "manufacturer_id",
    "price",
    "stock_quantity",
    "on_sale",
    "is_active",
    "listed_at",
    "description",
    "color",
    "graphics_chip_brand",
)


def publish_attachments(
    deps: BAODeps, refs: list[Ref] | None
) -> tuple[list[str], list[str]]:
    """Attachments explicitly provided for publication; nothing else is accepted."""
    ids: list[str] = []
    missing: list[str] = []
    for ref in refs or []:
        attachment = attachment_store.get(ref, deps.owner_scope, purpose="publish")
        if attachment is None or attachment.proposal_id is not None:
            missing.append(ref)
            continue
        ids.append(attachment.attachment_id)
        deps.track_attachment(attachment.attachment_id)
    return ids, missing


def _merge_delta(
    before: dict[str, Any],
    delta: ProductDelta,
    provided: set[str],
    definitions: object,
) -> tuple[dict[str, Any], list[str]]:
    after = dict(before)
    problems: list[str] = []
    for name in SCALAR_FIELDS:
        if name in provided:
            after[name] = getattr(delta, name)
    for name in delta.clear_fields:
        if name in NULLABLE_CLEARABLE:
            after[name] = None
        else:
            problems.append(f"{name}_cannot_be_cleared")
    if "characteristics" in provided or delta.clear_characteristics:
        canonical, unknown_codes, unknown_values, _ = resolve_characteristic_values(
            definitions,  # type: ignore[arg-type]
            dict(delta.characteristics or {}),
        )
        merged = dict(before.get("characteristics") or {})
        merged.update(canonical)
        for code in delta.clear_characteristics:
            merged[code.strip().lower()] = ("empty", ())
        after["characteristics"] = merged
        if unknown_codes:
            problems.append(f"unknown_characteristic_codes: {unknown_codes}")
        if unknown_values:
            problems.append(f"unknown_characteristic_values: {unknown_values}")
    return after, problems


def _proposal_result(
    deps: BAODeps,
    *,
    operation: str,
    title: str,
    product_id: int | None,
    before: dict[str, Any] | None,
    after: dict[str, Any],
    payload: dict[str, Any],
    versions: dict[str, datetime] | None = None,
    attachments: list[str] | None = None,
    image_ids: list[int] | None = None,
    summary: str = "",
) -> ToolResult[EditResult]:
    changes = build_changes(operation, before or {}, after)
    try:
        record = register_proposal_with_attachments(
            deps,
            owner=deps.owner_scope,
            operation=operation,
            target=ProposalTarget(
                kind="gallery" if operation.startswith("gallery.") else "product",
                title=title,
                product_id=product_id,
                product_ids=[product_id] if product_id else [],
            ),
            changes=changes,
            payload=payload,
            before={f"product:{product_id}": before} if product_id and before else {},
            after={f"product:{product_id}" if product_id else "new_product": after},
            versions={f"product:{product_id}": versions["product"]}
            if versions
            else None,
            attachments=attachments or [],
            image_ids=image_ids or [],
        )
    except ProposalAttachmentUnavailableError:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs"],
            warnings=["photo_attachment_unavailable: reattach the files"],
        )
    except ProposalCapacityExceededError:
        # Capacity refusal inside an already started stream: a structured
        # unavailable result, never a new HTTP status.
        return ToolResult[EditResult](
            status="unavailable", warnings=["service_overloaded"]
        )
    from app.ai.bao.proposal_state import view_of

    view = view_of(record, "ready")
    ref = reference_registry.register(
        kind="proposal",
        owner=deps.owner_scope,
        payload=view,
        filters={"proposal_id": record.proposal_id},
    ).ref
    data = EditResult(summary=summary, proposal=view, proposal_ref=ref)
    return ToolResult[EditResult](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="proposal_registry", at=datetime.now(UTC))],
        applied_filters={"product_id": product_id, "operation": operation},
    )


def prepare_product_change(
    ctx: RunContext[BAODeps],
    mode: Literal["create", "update"],
    product_ref: Ref | None = None,
    fields: ProductDelta | None = None,
    add_photo_refs: list[Ref] | None = None,
) -> ToolResult[EditResult]:
    """Prepare a new product or an exact field change of one existing product."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.write")
    deps.note_tool_call("prepare_product_change")
    delta = fields or ProductDelta()
    provided = set(delta.model_fields_set)
    attachments, missing_attachments = publish_attachments(deps, add_photo_refs)
    if missing_attachments:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs"],
            warnings=["photo_attachment_unavailable: reattach the files"],
        )

    if mode == "create":
        return _prepare_create(deps, delta, provided, attachments)
    return _prepare_update(deps, product_ref, delta, provided, attachments)


def _prepare_create(
    deps: BAODeps,
    delta: ProductDelta,
    provided: set[str],
    attachments: list[str],
) -> ToolResult[EditResult]:
    missing: list[str] = []
    for name in ("name", "product_type_id", "manufacturer_id", "price"):
        if getattr(delta, name) is None:
            missing.append(name)
    if missing:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=missing,
            warnings=[
                "required_for_creation: name, product_type_id, manufacturer_id, price"
            ],
            data=EditResult(
                summary="Not enough data to prepare a new product",
                missing_fields=missing,
            ),
        )
    with deps.db_session() as db:
        try:
            options = product_admin_service.form_options(db)
        except Exception:
            return ToolResult[EditResult](
                status="unavailable", warnings=["catalog_unavailable"]
            )
        type_row = None
        for group in options.categories:
            for product_type in group.product_types:
                if product_type.id == delta.product_type_id:
                    type_row = (product_type, group.category)
        if type_row is None:
            return ToolResult[EditResult](
                status="needs_input",
                missing_fields=["product_type_id"],
                warnings=["unknown_product_type"],
            )
        if not any(item.id == delta.manufacturer_id for item in options.manufacturers):
            return ToolResult[EditResult](
                status="needs_input",
                missing_fields=["manufacturer_id"],
                warnings=["unknown_manufacturer"],
            )
        definitions = product_admin_service.characteristic_definitions(
            db, type_row[1].id
        )

    canonical, unknown_codes, unknown_values, _missing_required = (
        resolve_characteristic_values(definitions, dict(delta.characteristics or {}))
    )
    problems = []
    if unknown_codes:
        problems.append(f"unknown_characteristic_codes: {unknown_codes}")
    if unknown_values:
        problems.append(f"unknown_characteristic_values: {unknown_values}")
    if problems:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["characteristics"],
            warnings=problems
            + [
                "dictionary: "
                + ", ".join(
                    f"{field.code}={'|'.join(option.value for option in field.options[:12])}"
                    for field in definitions.fields
                    if field.options
                )
            ],
        )

    payload_product: dict[str, Any] = {
        "name": delta.name,
        "product_type_id": delta.product_type_id,
        "manufacturer_id": delta.manufacturer_id,
        "price": delta.price,
        "stock_quantity": delta.stock_quantity or 0,
        "description": delta.description or "",
        "on_sale": bool(delta.on_sale) if delta.on_sale is not None else False,
        "is_active": bool(delta.is_active) if delta.is_active is not None else True,
    }
    for name in ("sku", "slug", "color", "graphics_chip_brand", "listed_at"):
        value = getattr(delta, name)
        if value is not None:
            payload_product[name] = value
    if canonical:
        values: list[dict[str, Any]] = []
        for code, spec in canonical.items():
            if spec[0] == "options":
                values.append(
                    {
                        "code": code,
                        "options": [
                            {"option_id": option_id, "quantity": quantity}
                            for option_id, quantity in spec[1]
                        ],
                    }
                )
            elif spec[0] == "dimensions":
                values.append(
                    {"code": code, "dimensions": [str(part) for part in spec[1]]}
                )
            elif spec[0] == "numeric":
                values.append({"code": code, "numeric_value": str(spec[1])})
        if values:
            payload_product["characteristics"] = values
    try:
        validated = AdminProductCreate(**payload_product)
    except ValidationError as error:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=[str(err["loc"][0]) for err in error.errors()][:8],
            warnings=[str(err["msg"]) for err in error.errors()][:8],
        )
    after = {
        "name": validated.name,
        "product_type_id": validated.product_type_id,
        "manufacturer_id": validated.manufacturer_id,
        "price": validated.price,
        "stock_quantity": validated.stock_quantity,
        "description": validated.description,
        "on_sale": validated.on_sale,
        "is_active": validated.is_active,
        "sku": validated.sku,
        "slug": validated.slug,
        "color": validated.color,
        "graphics_chip_brand": validated.graphics_chip_brand,
        "listed_at": validated.listed_at,
        "characteristics": canonical,
    }
    result = _proposal_result(
        deps,
        operation="product.create",
        title=validated.name,
        product_id=None,
        before=None,
        after=after,
        payload={"product": validated.model_dump(mode="json", exclude_none=True)},
        attachments=attachments,
        summary=f"Prepared creation of {validated.name}",
    )
    return result


def _prepare_update(
    deps: BAODeps,
    product_ref: Ref | None,
    delta: ProductDelta,
    provided: set[str],
    attachments: list[str],
) -> ToolResult[EditResult]:
    if not product_ref:
        return ToolResult[EditResult](
            status="needs_input", missing_fields=["product_ref"]
        )
    record = reference_registry.resolve(product_ref, deps.owner_scope)
    if record is None:
        return ToolResult[EditResult](
            status="unavailable", warnings=["reference_unavailable"]
        )
    ids = product_ids_of(record.payload)
    if not ids:
        return ToolResult[EditResult](
            status="unavailable", warnings=["no_product_reference"]
        )
    product_id = ids[0]

    with deps.db_session() as db:
        try:
            admin_detail = product_admin_service.get_product_detail(db, product_id)
        except NotFoundError:
            return ToolResult[EditResult](
                status="unavailable", warnings=["product_unavailable"]
            )
        before = product_field_values(admin_detail)
        definitions = product_admin_service.characteristic_definitions(
            db, admin_detail.category.id
        )

    after, problems = _merge_delta(before, delta, provided, definitions)
    if problems:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["characteristics"],
            warnings=problems,
        )
    changed = {name: after[name] for name in after if before.get(name) != after[name]}
    if not changed:
        return ToolResult[EditResult](
            status="unchanged",
            data=EditResult(summary="The product already matches the requested values"),
        )
    try:
        product_update_model(unflatten_fields(_flatten(changed)))
    except ValidationError as error:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=[str(err["loc"][0]) for err in error.errors()][:8],
            warnings=[str(err["msg"]) for err in error.errors()][:8],
        )
    if attachments:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs"],
            warnings=["add_photos_with_prepare_gallery_change"],
        )
    result = _proposal_result(
        deps,
        operation="product.update",
        title=admin_detail.name,
        product_id=product_id,
        before=before,
        after=after,
        payload={"product_id": product_id},
        versions={"product": admin_detail.updated_at},
        summary=f"Prepared {len(changed)} field change(s) for {admin_detail.name}",
    )
    return result


def _flatten(values: dict[str, Any]) -> dict[str, Any]:
    from app.ai.bao.proposal_state import flatten_fields

    return flatten_fields(values)


__all__ = ["NULLABLE_CLEARABLE", "prepare_product_change", "publish_attachments"]
