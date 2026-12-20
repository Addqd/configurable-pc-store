"""Deterministic, read-only validation of proposed configurations.

Used by `POST /api/v1/ai/proposals/validate` before any client-side apply, and to
build server-validated draft snapshots from bounded client ids. No writes occur.
"""

from __future__ import annotations

from decimal import Decimal

from sqlalchemy.orm import Session

from app.ai.schemas import (
    BuildDraftInput,
    BuildSlots,
    BuildSnapshot,
    CompatibilityReport,
    ProductReference,
    ProposalValidationRequest,
    ProposalValidationResponse,
    slots_signature,
)
from app.ai.skills.builder.compatibility_analysis.handler import check_build_selection
from app.ai.skills.catalog.product_search.handler import to_product_reference
from app.schemas.build import VALID_SLOTS, Slot
from app.services import catalog as catalog_service
from app.services import compatibility as compatibility_service


def build_draft_snapshot(
    db: Session,
    draft: BuildDraftInput | None,
    *,
    owner_scope: str,
    source: str = "current_draft",
) -> BuildSnapshot | None:
    """Validate client-supplied slot ids against real product records.

    Unknown product ids are dropped (treated as empty); existing products keep
    their id, including inactive ones so a review can report them as unavailable.
    """
    if draft is None:
        return None
    requested: dict[str, int] = {}
    slot_values: dict[str, int | None] = {
        str(key): value for key, value in draft.slots.items()
    }
    for slot in VALID_SLOTS:
        pid = slot_values.get(str(slot))
        if isinstance(pid, int) and pid > 0:
            requested[slot] = pid
    details = (
        catalog_service.get_products_for_build_editor(db, list(requested.values()))
        if requested
        else {}
    )
    slots: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    for slot, pid in requested.items():
        if pid in details:
            slots[slot] = pid
    return BuildSnapshot(
        slots=BuildSlots(**slots),
        baseline_signature=slots_signature(slots),
        editing_build_id=draft.editing_build_id,
        owner_scope=owner_scope,
        source=source,  # type: ignore[arg-type]
    )


def _invalid_response(
    request: ProposalValidationRequest,
    reasons: list[str],
    *,
    stale: bool = False,
    price_changed: bool = False,
) -> ProposalValidationResponse:
    return ProposalValidationResponse(
        valid=False,
        reasons=reasons[:12],
        slots=BuildSlots(),
        signature=slots_signature({slot: None for slot in VALID_SLOTS}),
        total_price_rub=Decimal("0.00"),
        compatibility=CompatibilityReport(overall_status="unknown"),
        products=[],
        stale=stale,
        price_changed=price_changed,
    )


def validate_proposal(
    db: Session, request: ProposalValidationRequest
) -> ProposalValidationResponse:
    """Revalidate the complete proposed selection against live catalog data."""
    reasons: list[str] = []
    selections: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    seen_slots: set[str] = set()
    for item in request.items:
        if item.slot in seen_slots:
            reasons.append(f"duplicate_slot:{item.slot}")
            continue
        seen_slots.add(item.slot)
        selections[item.slot] = item.product_id

    ids = [item.product_id for item in request.items]
    details = catalog_service.get_active_products_by_ids(db, ids)
    products: list[ProductReference] = []
    seen_products: set[int] = set()
    for item in request.items:
        if item.product_id in seen_products:
            reasons.append(f"duplicate_product:{item.product_id}")
        seen_products.add(item.product_id)
        detail = details.get(item.product_id)
        if detail is None:
            reasons.append(f"unavailable_product:{item.product_id}")
            continue
        if not detail.is_active:
            reasons.append(f"inactive_product:{item.product_id}")
        if detail.stock_quantity <= 0:
            reasons.append(f"out_of_stock:{item.product_id}")
        slot_check = compatibility_service.check_slot_compatibility(
            db, item.product_id, item.slot
        )
        if slot_check.status != "compatible":
            reasons.append(f"slot_mismatch:{item.slot}:{item.product_id}")
        products.append(to_product_reference(detail))

    signature = slots_signature(selections)
    selection = {slot: pid for slot, pid in selections.items() if pid is not None}
    compatibility: CompatibilityReport = (
        check_build_selection(selection, _DBDeps(db))
        if selection
        else CompatibilityReport(overall_status="unknown")
    )
    total = sum((detail.price for detail in details.values()), Decimal("0.00"))
    stale = False
    if (
        request.baseline_signature is not None
        and request.current_signature is not None
        and request.baseline_signature != request.current_signature
    ):
        stale = True
        reasons.append("stale_baseline")
    if compatibility.overall_status == "incompatible":
        reasons.append("incompatible_configuration")
    price_changed = False
    if request.expected_total_rub is not None and request.expected_total_rub != total:
        price_changed = True
        reasons.append("price_changed")
    # Fresh pre-application enforcement of the customer's explicit maximum: an
    # over-budget selection can never be applied under the original constraint.
    if request.max_total_rub is not None and total > request.max_total_rub:
        reasons.append("budget_exceeded")

    return ProposalValidationResponse(
        valid=not reasons,
        reasons=reasons[:12],
        slots=BuildSlots(**selections),
        signature=signature,
        total_price_rub=total,
        compatibility=compatibility,
        products=products[:8],
        stale=stale,
        price_changed=price_changed,
    )


class _DBDeps:
    def __init__(self, db: Session) -> None:
        self.db = db


def reference_for(db: Session, product_id: int) -> ProductReference | None:
    detail = catalog_service.get_active_product_by_id(db, product_id)
    return to_product_reference(detail) if detail is not None else None


# Keep the Slot import available for callers constructing requests.
__all__ = [
    "Slot",
    "build_draft_snapshot",
    "reference_for",
    "validate_proposal",
]
