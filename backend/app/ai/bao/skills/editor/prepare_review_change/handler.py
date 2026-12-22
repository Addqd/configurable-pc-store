"""`prepare_review_change` — create an administrative review or moderate an existing one.

Customer-authored content (author, rating, body) is never rewritten: for a
`source=user` review only publication, display date and the shop reply are
preparable. Permanent deletion is not offered here — hiding is not a deletion.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import ValidationError
from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.proposal_state import build_changes, view_of
from app.ai.bao.proposals import (
    ProposalCapacityExceededError,
    bao_proposal_registry,
    review_field_values,
)
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    EditResult,
    Evidence,
    ProposalTarget,
    Ref,
    ReviewDelta,
    ToolResult,
)
from app.schemas.admin_reviews import AdminReviewCreate, AdminReviewUpdate
from app.services import product_admin_service, review_admin_service
from app.services.errors import NotFoundError

CUSTOMER_CONTENT_FIELDS = frozenset({"author_name", "rating", "body"})
REVIEW_FIELDS = (
    "author_name",
    "rating",
    "body",
    "is_published",
    "store_reply",
    "displayed_at",
)


def prepare_review_change(
    ctx: RunContext[BAODeps],
    mode: Literal["create", "update"],
    product_ref: Ref,
    review_ref: Ref | None = None,
    fields: ReviewDelta | None = None,
) -> ToolResult[EditResult]:
    """Prepare an administrative review or a permitted change of an existing review."""
    deps = ctx.deps
    require_capability(deps.admin, "reviews.write")
    deps.note_tool_call("prepare_review_change")
    delta = fields or ReviewDelta()
    provided = set(delta.model_fields_set)
    product_record = reference_registry.resolve(product_ref, deps.owner_scope)
    if product_record is None:
        return ToolResult[EditResult](
            status="unavailable", warnings=["reference_unavailable"]
        )
    product_ids = product_ids_of(product_record.payload)
    if not product_ids:
        return ToolResult[EditResult](
            status="unavailable", warnings=["no_product_reference"]
        )
    product_id = product_ids[0]

    with deps.db_session() as db:
        try:
            product = product_admin_service.get_product_detail(db, product_id)
        except NotFoundError:
            return ToolResult[EditResult](
                status="unavailable", warnings=["product_unavailable"]
            )
        if mode == "create":
            return _prepare_create(deps, db, product, delta, provided)
        return _prepare_update(deps, db, product, review_ref, delta, provided)


def _prepare_create(
    deps: BAODeps,
    db: Any,
    product: Any,
    delta: ReviewDelta,
    provided: set[str],
) -> ToolResult[EditResult]:
    missing = [
        name
        for name in ("author_name", "rating", "body")
        if getattr(delta, name) is None
    ]
    if missing:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=missing,
            warnings=["required_for_creation: author_name, rating, body"],
            data=EditResult(
                summary="Not enough data to prepare a review", missing_fields=missing
            ),
        )
    payload: dict[str, Any] = {
        "author_name": delta.author_name,
        "rating": delta.rating,
        "body": delta.body,
        "is_published": bool(delta.is_published)
        if delta.is_published is not None
        else True,
    }
    if "store_reply" in provided and delta.store_reply is not None:
        payload["store_reply"] = delta.store_reply
    if delta.displayed_at is not None:
        payload["displayed_at"] = delta.displayed_at.isoformat()
    try:
        validated = AdminReviewCreate(**payload)
    except ValidationError as error:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=[str(err["loc"][0]) for err in error.errors()][:8],
            warnings=[str(err["msg"]) for err in error.errors()][:8],
        )
    after = {
        "author_name": validated.author_name,
        "rating": validated.rating,
        "body": validated.body,
        "is_published": validated.is_published,
        "store_reply": validated.store_reply,
        "displayed_at": validated.displayed_at,
    }
    changes = build_changes("review.create", {}, after)
    try:
        record = bao_proposal_registry.create(
            owner=deps.owner_scope,
            operation="review.create",
            target=ProposalTarget(
                kind="review", title=product.name, product_id=product.id
            ),
            changes=changes,
            payload={
                "product_id": product.id,
                "review": validated.model_dump(mode="json", exclude_none=True),
            },
            before={},
            after={"new_review": after},
        )
    except ProposalCapacityExceededError:
        # Capacity refusal inside an already started stream: a structured
        # unavailable result instead of a new HTTP status.
        return ToolResult[EditResult](
            status="unavailable", warnings=["service_overloaded"]
        )
    view = view_of(record, "ready")
    ref = reference_registry.register(
        kind="proposal",
        owner=deps.owner_scope,
        payload=view,
        filters={"proposal_id": record.proposal_id},
    ).ref
    return ToolResult[EditResult](
        status="ok",
        data=EditResult(
            summary=f"Prepared a new administrative review for {product.name}",
            proposal=view,
            proposal_ref=ref,
        ),
        refs=[ref],
        evidence=[Evidence(source="proposal_registry", at=datetime.now(UTC))],
        applied_filters={"product_id": product.id, "operation": "review.create"},
    )


def _prepare_update(
    deps: BAODeps,
    db: Any,
    product: Any,
    review_ref: Ref | None,
    delta: ReviewDelta,
    provided: set[str],
) -> ToolResult[EditResult]:
    if not review_ref:
        return ToolResult[EditResult](
            status="needs_input", missing_fields=["review_ref"]
        )
    record = reference_registry.resolve(review_ref, deps.owner_scope)
    if record is None:
        return ToolResult[EditResult](
            status="unavailable", warnings=["reference_unavailable"]
        )
    rows = getattr(record.payload, "items", None) or []
    if not rows:
        return ToolResult[EditResult](
            status="unavailable", warnings=["no_review_reference"]
        )
    candidate_ids = [row.review_id for row in rows]
    review_row = None
    for review_id in candidate_ids[:20]:
        try:
            row = review_admin_service.serialize(
                review_admin_service._load_review(db, review_id)
            )
        except NotFoundError:
            continue
        if row.product_id == product.id:
            review_row = row
            break
    if review_row is None:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["review_ref"],
            warnings=["review_not_of_product"],
        )

    if review_row.source != "admin":
        forbidden = sorted(provided & CUSTOMER_CONTENT_FIELDS)
        if forbidden:
            return ToolResult[EditResult](
                status="forbidden",
                warnings=["customer_review_content_is_read_only"],
                applied_filters={"forbidden_fields": forbidden},
                data=EditResult(summary="Customer review content cannot be edited"),
            )
    before = review_field_values(review_row)
    after = dict(before)
    for name in (
        "author_name",
        "rating",
        "body",
        "is_published",
        "store_reply",
        "displayed_at",
    ):
        if name in provided:
            after[name] = getattr(delta, name)
    if delta.clear_store_reply:
        after["store_reply"] = None
    if after["displayed_at"] is not None and isinstance(
        after["displayed_at"], datetime
    ):
        after["displayed_at"] = (
            after["displayed_at"].replace(tzinfo=UTC)
            if after["displayed_at"].tzinfo is None
            else after["displayed_at"].astimezone(UTC)
        )
    changed = {
        name: after[name] for name in REVIEW_FIELDS if before.get(name) != after[name]
    }
    if not changed:
        return ToolResult[EditResult](
            status="unchanged",
            data=EditResult(summary="The review already matches the requested values"),
        )
    try:
        validation_kwargs: dict[str, Any] = {
            key: (value.isoformat() if isinstance(value, datetime) else value)
            for key, value in changed.items()
        }
        AdminReviewUpdate(
            expected_updated_at=review_row.updated_at,
            **validation_kwargs,
        )
    except ValidationError as error:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=[str(err["loc"][0]) for err in error.errors()][:8],
            warnings=[str(err["msg"]) for err in error.errors()][:8],
        )
    changes = build_changes("review.update", before, after)
    requires_confirmation = (
        "store_reply" in changed and before.get("store_reply") is not None
    )
    try:
        proposal = bao_proposal_registry.create(
            owner=deps.owner_scope,
            operation="review.update",
            target=ProposalTarget(
                kind="review",
                title=f"{product.name}: review #{review_row.id}",
                product_id=product.id,
                review_id=review_row.id,
            ),
            changes=changes,
            payload={"product_id": product.id, "review_id": review_row.id},
            before={f"review:{review_row.id}": before},
            after={f"review:{review_row.id}": after},
            versions={f"review:{review_row.id}": review_row.updated_at},
            note="replaces_an_existing_shop_reply" if requires_confirmation else None,
        )
    except ProposalCapacityExceededError:
        return ToolResult[EditResult](
            status="unavailable", warnings=["service_overloaded"]
        )
    view = view_of(proposal, "ready")
    ref = reference_registry.register(
        kind="proposal",
        owner=deps.owner_scope,
        payload=view,
        filters={"proposal_id": proposal.proposal_id},
    ).ref
    return ToolResult[EditResult](
        status="ok",
        data=EditResult(
            summary=f"Prepared {len(changed)} change(s) for review #{review_row.id}",
            proposal=view,
            proposal_ref=ref,
        ),
        refs=[ref],
        evidence=[Evidence(source="proposal_registry", at=datetime.now(UTC))],
        applied_filters={"product_id": product.id, "review_id": review_row.id},
    )


__all__ = ["CUSTOMER_CONTENT_FIELDS", "prepare_review_change"]
