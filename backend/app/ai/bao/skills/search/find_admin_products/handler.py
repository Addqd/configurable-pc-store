"""`find_admin_products` — verified administrative product search (owner: search).

Known ids are resolved in one bounded batch that preserves the requested order and
reports missing ids; text search goes through the administrative list service
(exact SKU/name first). An identical read with identical normalized parameters is
not executed twice in the same run.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Page,
    ProductFilters,
    ProductSet,
    ToolResult,
    ToolStatus,
    card_from_summary,
)
from app.services import product_admin_service


def _cache_key(
    query: str | None, product_ids: list[int], filters: ProductFilters, page: Page
) -> str:
    return json.dumps(
        {
            "q": (query or filters.q or "").strip().casefold(),
            "ids": product_ids,
            "category": filters.category,
            "product_type": filters.product_type,
            "manufacturer": filters.manufacturer,
            "status": filters.status,
            "sort": filters.sort,
            "page": page.page,
            "page_size": page.page_size,
        },
        sort_keys=True,
    )


def find_admin_products(
    ctx: RunContext[BAODeps],
    query: str | None = None,
    product_ids: list[int] | None = None,
    filters: ProductFilters | None = None,
    page: Page | None = None,
) -> ToolResult[ProductSet]:
    """Find administrative product cards by title, SKU, category or known ids."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.read")
    deps.note_tool_call("find_admin_products")
    filters = filters or ProductFilters()
    page = page or Page()
    ids = list(dict.fromkeys(int(pid) for pid in (product_ids or []) if int(pid) > 0))[
        :50
    ]
    key = _cache_key(query, ids, filters, page)
    cached = deps.recall("search", f"find_admin_products:{key}")
    if isinstance(cached, ToolResult):
        return cached

    evidence = Evidence(source="product_admin_service", at=datetime.now(UTC))
    status: ToolStatus
    with deps.db_session() as db:
        if ids:
            ordered, missing = product_admin_service.get_products_by_ids(db, ids)
            cards = [card_from_summary(item) for item in ordered]
            data = ProductSet(
                items=cards,
                total=len(cards),
                page=1,
                page_size=max(1, len(cards)) if cards else 20,
                total_pages=1,
                missing_ids=missing,
            )
            warnings = [f"missing_ids: {missing}"] if missing else []
            status = "partial" if cards and missing else "ok" if cards else "empty"
            if not cards and missing:
                status = "empty"
        else:
            result = product_admin_service.list_products(
                db,
                page=page.page,
                page_size=page.page_size,
                q=(query or filters.q),
                category=filters.category,
                product_type=filters.product_type,
                manufacturer=filters.manufacturer,
                status=filters.status,
                sort=filters.sort,
            )
            data = ProductSet(
                items=[card_from_summary(item) for item in result.items],
                total=result.total,
                page=result.page,
                page_size=result.page_size,
                total_pages=result.total_pages,
            )
            warnings = []
            status = "ok" if data.items else "empty"

    applied = {
        "q": (query or filters.q) or None,
        "product_ids": ids or None,
        "category": filters.category,
        "product_type": filters.product_type,
        "manufacturer": filters.manufacturer,
        "status": filters.status,
        "sort": filters.sort,
        "page": page.page,
        "page_size": page.page_size,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="product_set",
        owner=deps.owner_scope,
        payload=data,
        filters=applied,
    ).ref
    result_envelope = ToolResult[ProductSet](
        status=status,
        data=data,
        refs=[ref],
        evidence=[evidence],
        applied_filters=applied,
        warnings=warnings,
        next_page=page.page + 1 if data.total_pages > page.page else None,
    )
    deps.remember("search", f"find_admin_products:{key}", result_envelope)
    return result_envelope


__all__ = ["find_admin_products"]
