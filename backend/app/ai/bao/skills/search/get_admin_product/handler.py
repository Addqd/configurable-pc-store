"""`get_admin_product` — verified detail of one product referenced by a result ref."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    Evidence,
    ProductDetail,
    ProductSection,
    Ref,
    ToolResult,
    detail_from_admin,
)
from app.services import product_admin_service
from app.services.errors import NotFoundError


def get_admin_product(
    ctx: RunContext[BAODeps],
    product_ref: Ref,
    include: list[ProductSection] | None = None,
) -> ToolResult[ProductDetail]:
    """Show verified fields, characteristics, price, stock and gallery of one product."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.read")
    deps.note_tool_call("get_admin_product")
    record = reference_registry.resolve(product_ref, deps.owner_scope)
    if record is None:
        return ToolResult[ProductDetail](
            status="unavailable", warnings=["reference_unavailable"]
        )
    ids = product_ids_of(record.payload)
    if not ids:
        ids = [int(record.payload)] if isinstance(record.payload, int) else []
    if not ids:
        return ToolResult[ProductDetail](
            status="unavailable", warnings=["no_product_reference"]
        )

    with deps.db_session() as db:
        try:
            detail = product_admin_service.get_product_detail(db, ids[0])
        except NotFoundError:
            return ToolResult[ProductDetail](
                status="unavailable", warnings=["product_unavailable"]
            )

    data = detail_from_admin(detail)
    sections = list(include or [])
    ref = reference_registry.register(
        kind="product_detail",
        owner=deps.owner_scope,
        payload=data,
        filters={"product_id": data.product.product_id},
    ).ref
    return ToolResult[ProductDetail](
        status="ok",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="product_admin_service", at=datetime.now(UTC))],
        applied_filters={"product_id": data.product.product_id, "include": sections},
    )


__all__ = ["get_admin_product"]
