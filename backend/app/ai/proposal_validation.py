"""Deterministic, read-only validation of proposed configurations.

Used by `POST /api/v1/ai/proposals/validate` before any client-side apply, and to
build server-validated draft snapshots from bounded client ids. No writes occur.

Every rejection carries a structured `code` and `stage` so the frontend can show
one exact localized message without collapsing different failures together.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.ai.authorization import (
    affected_slots,
    removal_slots,
)
from app.ai.schemas import (
    BuildDraftInput,
    BuildSlots,
    BuildSnapshot,
    CompatibilityReport,
    ProductReference,
    ProposalValidationRequest,
    ProposalValidationResponse,
    ValidationErrorCode,
    slots_signature,
)
from app.ai.skills.builder.compatibility_analysis.handler import check_build_selection
from app.ai.skills.catalog.product_search.handler import to_product_reference
from app.schemas.build import VALID_SLOTS, Slot
from app.services import catalog as catalog_service
from app.services import compatibility as compatibility_service

# Priority order used to select the single primary rejection code when several
# problems exist at once (most specific/security-relevant first).
_CODE_PRIORITY: dict[str, int] = {
    "malformed_proposal": 1,
    "unauthorized_operation": 2,
    "changed_draft": 3,
    "stale_proposal": 4,
    "unavailable_product": 5,
    "invalid_category": 6,
    "compatibility_failure": 7,
    "budget_exceeded": 8,
    "changed_price": 9,
}


def slots_from_signature(signature: str | None) -> dict[str, int | None] | None:
    """Parse the shared draft signature back into slot ids (client-untrusted)."""
    if not signature:
        return None
    result: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    seen = 0
    for part in signature.split("|"):
        if ":" not in part:
            continue
        slot, _, raw = part.partition(":")
        slot = slot.strip()
        if slot not in result:
            return None
        seen += 1
        if raw.strip() in ("", "-"):
            result[slot] = None
            continue
        try:
            value = int(raw.strip())
        except ValueError:
            return None
        if value <= 0:
            return None
        result[slot] = value
    if seen != len(VALID_SLOTS):
        return None
    return result


def build_draft_snapshot(
    db: Session,
    draft: BuildDraftInput | None,
    *,
    owner_scope: str,
    source: str = "current_draft",
) -> BuildSnapshot | None:
    """Validate client-supplied slot ids against real product records.

    Resolvable ids keep their record. An id that cannot be resolved is NOT
    silently dropped (which would turn a data error into an "empty" slot and
    later into a removal): the raw id stays in `slots` and the slot is listed in
    `invalid_slots`; every mutation tool fails closed on such a draft.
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
    invalid: list[Slot] = []
    for slot, pid in requested.items():
        if pid in details:
            slots[slot] = pid
        else:
            slots[slot] = pid
            invalid.append(slot)  # type: ignore[arg-type]
    return BuildSnapshot(
        slots=BuildSlots(**slots),
        baseline_signature=slots_signature(slots),
        editing_build_id=draft.editing_build_id,
        owner_scope=owner_scope,
        source=source,  # type: ignore[arg-type]
        invalid_slots=invalid,
        draft_id=draft.draft_id,
        draft_revision=draft.revision,
    )


def _invalid_response(
    request: ProposalValidationRequest,
    reasons: list[str],
    *,
    code: ValidationErrorCode = "malformed_proposal",
    stage: str = "request",
    stale: bool = False,
    price_changed: bool = False,
    affected: list[Slot] | None = None,
) -> ProposalValidationResponse:
    return ProposalValidationResponse(
        valid=False,
        code=code,
        stage=stage,
        affected_slots=affected or [],
        reasons=reasons[:12],
        slots=BuildSlots(),
        signature=slots_signature({slot: None for slot in VALID_SLOTS}),
        total_price_rub=Decimal("0.00"),
        compatibility=CompatibilityReport(
            overall_status="unknown", checked=False, complete=False
        ),
        products=[],
        stale=stale,
        price_changed=price_changed,
    )


def reject_malformed_request(
    reasons: list[str],
    *,
    code: ValidationErrorCode = "malformed_proposal",
    stage: str = "request",
    proposal_id: str | None = None,
) -> ProposalValidationResponse:
    """Structured rejection used when the raw body fails the strict schema."""
    return _invalid_response(
        ProposalValidationRequest.model_construct(
            items=[],
            proposal_id=proposal_id,  # type: ignore[arg-type]
        ),
        reasons,
        code=code,
        stage=stage,
    )


def validate_proposal(
    db: Session, request: ProposalValidationRequest
) -> ProposalValidationResponse:
    """Revalidate the complete proposed selection against live catalog data."""
    issues: list[tuple[int, ValidationErrorCode, str, str]] = []

    def add(code: ValidationErrorCode, reason: str, stage: str) -> None:
        issues.append((_CODE_PRIORITY.get(code, 99), code, reason, stage))

    selections: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    seen_slots: set[str] = set()
    for item in request.items:
        if item.slot in seen_slots:
            add("malformed_proposal", f"duplicate_slot:{item.slot}", "request")
            continue
        seen_slots.add(item.slot)
        selections[item.slot] = item.product_id

    current = slots_from_signature(request.current_signature)
    changed_slots: list[Slot] = []
    if current is not None:
        changed_slots = affected_slots(current, selections)
        if not changed_slots:
            add("stale_proposal", "no_changes", "stale")
        if (
            request.baseline_signature is not None
            and request.current_signature is not None
            and request.baseline_signature != request.current_signature
        ):
            add("changed_draft", "stale_baseline", "stale")
            add("changed_draft", "changed_draft", "stale")
        removals = removal_slots(current, selections)
        for slot in removals:
            if not request.removal_allowed:
                add(
                    "unauthorized_operation",
                    f"unauthorized_removal:{slot}",
                    "authorization",
                )
        if request.operation in ("general", "review") and changed_slots:
            add("unauthorized_operation", "operation_not_authorized", "authorization")
        if request.operation == "modify_slots" or (
            request.allowed_slots and request.operation not in ("new_build", "rollback")
        ):
            allowed = {str(slot) for slot in request.allowed_slots}
            for slot in changed_slots:
                if str(slot) not in allowed:
                    add(
                        "unauthorized_operation",
                        f"unexpected_slot:{slot}",
                        "authorization",
                    )
    elif (
        request.baseline_signature is not None
        and request.current_signature is not None
        and request.baseline_signature != request.current_signature
    ):
        add("changed_draft", "stale_baseline", "stale")
        add("changed_draft", "changed_draft", "stale")

    ids = [item.product_id for item in request.items]
    details = catalog_service.get_active_products_by_ids(db, ids)
    products: list[ProductReference] = []
    seen_products: set[int] = set()
    for item in request.items:
        if item.product_id in seen_products:
            add("malformed_proposal", f"duplicate_product:{item.product_id}", "request")
        seen_products.add(item.product_id)
        detail = details.get(item.product_id)
        if detail is None:
            add(
                "unavailable_product",
                f"unavailable_product:{item.product_id}",
                "catalog",
            )
            continue
        if not detail.is_active:
            add("unavailable_product", f"inactive_product:{item.product_id}", "catalog")
        if detail.stock_quantity <= 0:
            add("unavailable_product", f"out_of_stock:{item.product_id}", "catalog")
        slot_check = compatibility_service.check_slot_compatibility(
            db, item.product_id, item.slot
        )
        if slot_check.status != "compatible":
            add(
                "invalid_category",
                f"slot_mismatch:{item.slot}:{item.product_id}",
                "category",
            )
        products.append(to_product_reference(detail))

    signature = slots_signature(selections)
    selection = {slot: pid for slot, pid in selections.items() if pid is not None}
    compatibility: CompatibilityReport = (
        check_build_selection(selection, _DBDeps(db))
        if selection
        else CompatibilityReport(
            overall_status="unknown", checked=False, complete=False
        )
    )
    total = sum(
        (
            detail.price
            for pid, detail in details.items()
            if pid in {item.product_id for item in request.items}
        ),
        Decimal("0.00"),
    )
    stale = any(code in ("changed_draft", "stale_proposal") for _, code, _, _ in issues)
    if compatibility.overall_status == "incompatible":
        add("compatibility_failure", "incompatible_configuration", "compatibility")
    price_changed = False
    if request.expected_total_rub is not None and request.expected_total_rub != total:
        price_changed = True
        add("changed_price", "price_changed", "price")
    # Fresh pre-application enforcement of the customer's explicit maximum: an
    # over-budget selection can never be applied under the original constraint.
    if request.max_total_rub is not None and total > request.max_total_rub:
        add("budget_exceeded", "budget_exceeded", "budget")

    issues.sort(key=lambda entry: entry[0])
    primary_code: ValidationErrorCode = issues[0][1] if issues else "ok"
    primary_stage = issues[0][3] if issues else "ok"
    reasons = [reason for _, _, reason, _ in issues]

    return ProposalValidationResponse(
        valid=not issues,
        code=primary_code,
        stage=primary_stage,
        affected_slots=changed_slots,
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


def proposal_diagnostics(request: Any) -> dict[str, Any]:
    """Safe, sanitized diagnostics of one validation request (no secrets/content)."""
    items = getattr(request, "items", None) or []
    return {
        "run_id": getattr(request, "run_id", None),
        "proposal_id": getattr(request, "proposal_id", None),
        "operation": getattr(request, "operation", None),
        "slots": sorted(
            {
                str(getattr(item, "slot", ""))
                for item in items
                if getattr(item, "slot", None)
            }
        ),
        "allowed_slots": list(getattr(request, "allowed_slots", []) or []),
        "removal_allowed": bool(getattr(request, "removal_allowed", False)),
    }


# Keep the Slot import available for callers constructing requests.
__all__ = [
    "Slot",
    "build_draft_snapshot",
    "proposal_diagnostics",
    "reference_for",
    "reject_malformed_request",
    "slots_from_signature",
    "validate_proposal",
]
