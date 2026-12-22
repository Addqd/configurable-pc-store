"""`find_admin_reviews` — reviews and shop replies with the permitted actions."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Page,
    Ref,
    ReviewFilters,
    ReviewSet,
    ToolResult,
    ToolStatus,
    review_row_from_admin,
)
from app.services import review_admin_service
from app.services.errors import NotFoundError


def find_admin_reviews(
    ctx: RunContext[BAODeps],
    product_ref: Ref | None = None,
    review_ref: Ref | None = None,
    filters: ReviewFilters | None = None,
    page: Page | None = None,
) -> ToolResult[ReviewSet]:
    """Find reviews by product, text, rating, date, publication, source or reply state."""
    deps = ctx.deps
    require_capability(deps.admin, "reviews.read")
    deps.note_tool_call("find_admin_reviews")
    filters = filters or ReviewFilters()
    page = page or Page()

    product_id = filters.product_id
    if product_id is None and product_ref:
        record = reference_registry.resolve(product_ref, deps.owner_scope)
        if record is None:
            return ToolResult[ReviewSet](
                status="unavailable", warnings=["reference_unavailable"]
            )
        ids = product_ids_of(record.payload)
        product_id = ids[0] if ids else None

    targeted: list[int] = []
    if review_ref:
        record = reference_registry.resolve(review_ref, deps.owner_scope)
        if record is None:
            return ToolResult[ReviewSet](
                status="unavailable", warnings=["reference_unavailable"]
            )
        payload = record.payload
        rows = getattr(payload, "items", None) or []
        targeted = [
            int(row.review_id) for row in rows if isinstance(row.review_id, int)
        ][:20]

    with deps.db_session() as db:
        if targeted:
            items = []
            for review_id in targeted:
                try:
                    review = review_admin_service.serialize(
                        review_admin_service._load_review(db, review_id)
                    )
                except NotFoundError:
                    continue
                items.append(review_row_from_admin(review))
            data = ReviewSet(
                items=items,
                total=len(items),
                page=1,
                page_size=max(1, len(items)) if items else 20,
                total_pages=1,
            )
        else:
            result = review_admin_service.list_reviews(
                db,
                product_id=product_id,
                page=page.page,
                page_size=page.page_size,
                q=filters.q,
                status=filters.status,
                source=filters.source,
                min_rating=filters.min_rating,
                max_rating=filters.max_rating,
                date_from=filters.date_from,
                date_to=filters.date_to,
                has_reply=filters.has_reply,
                sort=filters.sort,
            )
            data = ReviewSet(
                items=[review_row_from_admin(row) for row in result.items],
                total=result.total,
                page=result.page,
                page_size=result.page_size,
                total_pages=result.total_pages,
            )

    applied = {
        "product_id": product_id,
        "q": filters.q,
        "status": filters.status if filters.status != "all" else None,
        "source": filters.source if filters.source != "all" else None,
        "min_rating": filters.min_rating,
        "max_rating": filters.max_rating,
        "date_from": filters.date_from.isoformat() if filters.date_from else None,
        "date_to": filters.date_to.isoformat() if filters.date_to else None,
        "has_reply": filters.has_reply,
        "sort": filters.sort,
        "page": page.page,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    status: ToolStatus = "ok" if data.items else "empty"
    if data.total > len(data.items) and targeted:
        status = "partial"
    ref = reference_registry.register(
        kind="review_set", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[ReviewSet](
        status=status,
        data=data,
        refs=[ref],
        evidence=[Evidence(source="review_admin_service", at=datetime.now(UTC))],
        applied_filters=applied,
        warnings=["sample_truncated"] if status == "partial" else [],
        next_page=page.page + 1 if data.total_pages > page.page else None,
    )


__all__ = ["find_admin_reviews"]
