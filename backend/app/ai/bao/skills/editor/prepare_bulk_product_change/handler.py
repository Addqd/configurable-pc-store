"""`prepare_bulk_product_change` — one identical absolute change for a frozen selection."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.proposal_state import build_changes
from app.ai.bao.proposals import (
    ProposalCapacityExceededError,
    bao_proposal_registry,
    product_field_values,
)
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    BulkOperation,
    EditResult,
    Evidence,
    ProposalChange,
    ProposalTarget,
    Ref,
    ToolResult,
)
from app.services import product_admin_service
from app.services.errors import NotFoundError

MAX_BULK_ITEMS = 50
MAX_DISPLAY_CHANGES = 20


def _target_value(
    current: Decimal | int, operation: BulkOperation
) -> Decimal | int | None:
    if operation.field == "on_sale" or operation.field == "is_active":
        return bool(operation.value)
    if operation.field == "stock_quantity":
        base = int(current)
        if operation.op == "set":
            return int(operation.value)  # type: ignore[arg-type]
        if operation.op == "increment":
            result = base + int(operation.value)  # type: ignore[arg-type]
            return result if result >= 0 else None
        return None
    price = Decimal(current)
    if operation.op == "set":
        result_price = Decimal(str(operation.value))
    elif operation.op == "increment":
        result_price = price + Decimal(str(operation.value))
    else:
        percent = Decimal(str(operation.value))
        if percent <= 0 or percent > 100:
            return None
        result_price = (price * (Decimal(100) - percent) / Decimal(100)).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
    return result_price if result_price >= 0 else None


def prepare_bulk_product_change(
    ctx: RunContext[BAODeps],
    selection_ref: Ref,
    operation: BulkOperation,
    exclusions: list[Ref] | None = None,
) -> ToolResult[EditResult]:
    """Freeze the verified selection and compute absolute values for every row."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.write")
    deps.note_tool_call("prepare_bulk_product_change")
    record = reference_registry.resolve(selection_ref, deps.owner_scope)
    if record is None:
        return ToolResult[EditResult](
            status="unavailable", warnings=["reference_unavailable"]
        )
    ids = product_ids_of(record.payload)
    if not ids:
        return ToolResult[EditResult](
            status="needs_input", missing_fields=["selection_ref"]
        )
    excluded: list[int] = []
    for ref in exclusions or []:
        exclusion = reference_registry.resolve(ref, deps.owner_scope)
        if exclusion is not None:
            excluded.extend(product_ids_of(exclusion.payload))
    selected = [product_id for product_id in ids if product_id not in excluded]
    if not selected:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["selection_ref"],
            warnings=["empty_selection"],
        )
    if len(selected) > MAX_BULK_ITEMS:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["selection_ref"],
            warnings=[
                f"selection has {len(selected)} products; narrow it to {MAX_BULK_ITEMS}"
            ],
        )
    if operation.field == "stock_quantity" and operation.op == "percent":
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["operation"],
            warnings=["percent is supported for price only"],
        )

    items: list[dict[str, Any]] = []
    changes: list[ProposalChange] = []
    skipped: list[int] = []
    with deps.db_session() as db:
        for product_id in selected:
            try:
                detail = product_admin_service.get_product_detail(db, product_id)
            except NotFoundError:
                skipped.append(product_id)
                continue
            before = product_field_values(detail)
            target = _target_value(before[operation.field], operation)
            if target is None:
                skipped.append(product_id)
                continue
            after = dict(before)
            after[operation.field] = target
            if target == before[operation.field]:
                skipped.append(product_id)
                continue
            items.append(
                {
                    "product_id": product_id,
                    "title": detail.name,
                    "before": {operation.field: before[operation.field]},
                    "after": {operation.field: target},
                    "version": detail.updated_at.isoformat(),
                }
            )
            if len(changes) < MAX_DISPLAY_CHANGES:
                row_changes = build_changes(
                    "product.bulk",
                    {operation.field: before[operation.field]},
                    {operation.field: target},
                )
                for row in row_changes:
                    changes.append(
                        ProposalChange(
                            field=f"{operation.field}:{product_id}",
                            label=f"{detail.name}: {row.label}",
                            before=row.before,
                            after=row.after,
                            unit=row.unit,
                        )
                    )

    if not items:
        return ToolResult[EditResult](
            status="unchanged",
            data=EditResult(summary="No product needs this change"),
            warnings=[f"skipped: {skipped}"] if skipped else [],
        )
    before_map = {f"product:{item['product_id']}": item["before"] for item in items}
    after_map = {f"product:{item['product_id']}": item["after"] for item in items}
    versions = {
        f"product:{item['product_id']}": datetime.fromisoformat(item["version"])
        for item in items
    }
    try:
        proposal = bao_proposal_registry.create(
            owner=deps.owner_scope,
            operation="product.bulk",
            target=ProposalTarget(
                kind="bulk",
                title=f"bulk {operation.op} {operation.field}",
                product_ids=[item["product_id"] for item in items],
            ),
            changes=changes,
            payload={"items": items, "operation": operation.model_dump(mode="json")},
            before=before_map,
            after=after_map,
            versions=versions,
        )
    except ProposalCapacityExceededError:
        # Capacity refusal inside an already started stream stays a structured
        # unavailable result; the HTTP status is never changed mid-stream.
        return ToolResult[EditResult](
            status="unavailable", warnings=["service_overloaded"]
        )
    from app.ai.bao.proposal_state import view_of

    view = view_of(proposal, "ready")
    ref = reference_registry.register(
        kind="proposal",
        owner=deps.owner_scope,
        payload=view,
        filters={"proposal_id": proposal.proposal_id},
    ).ref
    data = EditResult(
        summary=f"Prepared {operation.op} {operation.field} for {len(items)} product(s)",
        proposal=view,
        proposal_ref=ref,
    )
    return ToolResult[EditResult](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="proposal_registry", at=datetime.now(UTC))],
        applied_filters={
            "product_ids": [item["product_id"] for item in items],
            "field": operation.field,
            "op": operation.op,
        },
        warnings=[f"skipped: {skipped}"] if skipped else [],
    )


__all__ = ["MAX_BULK_ITEMS", "prepare_bulk_product_change"]
