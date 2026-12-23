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

from app.ai.uxo.authorization import affected_slots
from app.ai.uxo.proposals import ProposalRegistry, RegisteredProposal, proposal_registry
from app.ai.uxo.schemas import (
    AuthorizedOperation,
    BuildDraftInput,
    BuildSlots,
    BuildSnapshot,
    CompatibilityReport,
    ProductCharacteristicValue,
    ProductReference,
    ProposalValidationRequest,
    ProposalValidationResponse,
    ValidatedProductDetail,
    ValidationErrorCode,
    availability_of,
    slots_signature,
)
from app.ai.uxo.skills.builder.compatibility_analysis.handler import (
    check_build_selection,
)
from app.ai.uxo.skills.catalog.product_search.handler import to_product_reference
from app.schemas.build import VALID_SLOTS, Slot
from app.services import catalog as catalog_service
from app.services import compatibility as compatibility_service

# Priority order used to select the single primary rejection code when several
# problems exist at once (most specific/security-relevant first).
_CODE_PRIORITY: dict[str, int] = {
    "malformed_proposal": 1,
    "proposal_expired": 2,
    "unauthorized_operation": 3,
    "changed_draft": 4,
    "stale_proposal": 5,
    "unavailable_product": 6,
    "invalid_category": 7,
    "compatibility_failure": 8,
    "budget_exceeded": 9,
    "changed_price": 10,
}


def _characteristic_rows(detail: Any) -> list[ProductCharacteristicValue]:
    """Complete verified structured characteristics of one catalog record."""
    rows: list[ProductCharacteristicValue] = []
    for row in getattr(detail, "characteristics", None) or []:
        code = getattr(row, "code", None)
        name = getattr(row, "name", None)
        if not code or not name:
            continue
        options: list[dict[str, Any]] = []
        for option in getattr(row, "options", None) or []:
            if isinstance(option, dict):
                options.append(dict(option))
                continue
            options.append(
                {
                    "option_id": getattr(option, "option_id", None)
                    or getattr(option, "id", None),
                    "value": getattr(option, "value", None),
                    "quantity": getattr(option, "quantity", 1),
                }
            )
        rows.append(
            ProductCharacteristicValue(
                code=str(code),
                name=str(name),
                data_type=str(getattr(row, "data_type", "string") or "string"),
                editor=getattr(row, "editor", None),
                unit=getattr(row, "unit", None),
                value=getattr(row, "value", None),
                display_value=str(getattr(row, "display_value", "") or ""),
                options=options[:64],
                show_in_short=bool(getattr(row, "show_in_short", False)),
                show_in_details=bool(getattr(row, "show_in_details", False)),
            )
        )
    return rows[:60]


def to_validated_product_detail(detail: Any) -> ValidatedProductDetail:
    """Map a real catalog detail (already fetched for validation) to the response."""
    reference = to_product_reference(detail)
    return ValidatedProductDetail(
        product_id=reference.product_id,
        slug=reference.slug,
        name=reference.name,
        category_slug=reference.category_slug,
        category_name=reference.category_name,
        product_type_name=reference.product_type_name,
        manufacturer_name=reference.manufacturer_name,
        image_url=reference.image_url,
        price_rub=reference.price_rub,
        short_specs=reference.short_specs,
        is_active=reference.is_active,
        availability=availability_of(
            is_active=detail.is_active, stock_quantity=detail.stock_quantity
        ),
        stock_quantity=detail.stock_quantity,
        product_url=reference.product_url,
        characteristics=_characteristic_rows(detail),
    )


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


def _registry_rejection(
    request: ProposalValidationRequest, reason: str = "proposal_unknown_or_expired"
) -> ProposalValidationResponse:
    return _invalid_response(
        request,
        [reason],
        code="proposal_expired",
        stage="registry",
    )


def validate_proposal(
    db: Session,
    request: ProposalValidationRequest,
    *,
    registry: ProposalRegistry | None = None,
    owner_key: str = "guest",
) -> ProposalValidationResponse:
    """Revalidate the complete proposed selection against the registered proposal.

    All client-supplied authorization claims (`operation`, `allowed_slots`,
    `removal_allowed`, `baseline_signature`) are untrusted: the authoritative
    effects are derived from the server-side `RegisteredProposal` retrieved by
    its opaque id and verified owner. Unknown/expired/foreign proposals and
    drafts are rejected with structured codes.
    """
    store = registry or proposal_registry
    record: RegisteredProposal | None = store.get(request.proposal_id, owner_key)
    if record is None:
        return _registry_rejection(request)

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

    # Authoritative authorization derived exclusively from the registered proposal.
    operation: AuthorizedOperation = record.operation
    removal_allowed = record.removal_allowed

    # Draft identity / editing build identity verification.
    if record.draft_id is not None and (
        request.draft_id is None or request.draft_id != record.draft_id
    ):
        add("changed_draft", "different_draft", "stale")
    if (
        record.editing_build_id is not None
        and request.editing_build_id is not None
        and request.editing_build_id != record.editing_build_id
    ):
        add("changed_draft", "different_editing_build", "stale")
    if (
        record.initial_revision is not None
        and request.draft_revision is not None
        and request.draft_revision < record.initial_revision
    ):
        add("changed_draft", "stale_revision", "stale")

    # `current` is the client-declared current draft (parsed from the signature
    # but re-derived only as a change baseline; the registered target is the
    # authority for allowed effects).
    current = slots_from_signature(request.current_signature)
    if current is None:
        add("malformed_proposal", "missing_baseline", "request")
        current = {slot: None for slot in VALID_SLOTS}
    if (
        request.baseline_signature is not None
        and request.current_signature is not None
        and request.baseline_signature != request.current_signature
    ):
        add("changed_draft", "stale_baseline", "stale")
        add("changed_draft", "changed_draft", "stale")

    changed_slots = affected_slots(current, selections)
    if not changed_slots:
        add("stale_proposal", "no_changes", "stale")

    # Registered target enforcement for every changed slot.
    for slot in changed_slots:
        slot_name = str(slot)
        if not record.allows_slot(slot_name):
            add(
                "unauthorized_operation",
                f"unexpected_slot:{slot_name}",
                "authorization",
            )
            continue
        expected = record.target_slots.get(slot_name)
        actual = selections.get(slot_name)
        if expected is None:
            # Removing a component requires explicit registered authorization.
            if not removal_allowed:
                add(
                    "unauthorized_operation",
                    f"unauthorized_removal:{slot_name}",
                    "authorization",
                )
            elif actual is not None:
                add(
                    "unauthorized_operation",
                    f"unauthorized_target:{slot_name}",
                    "authorization",
                )
        elif actual is None:
            # Removing a component requires explicit registered removal
            # authorization, even when the registered target is non-null.
            if not removal_allowed:
                add(
                    "unauthorized_operation",
                    f"unauthorized_removal:{slot_name}",
                    "authorization",
                )
            else:
                add(
                    "unauthorized_operation",
                    f"unauthorized_target:{slot_name}",
                    "authorization",
                )
        elif actual != expected:
            # An allowed slot may only be changed to the exact registered target:
            # no unauthorized product substitution is ever accepted.
            add(
                "unauthorized_operation",
                f"unauthorized_target:{slot_name}",
                "authorization",
            )
    if operation in ("general", "review") and changed_slots:
        add("unauthorized_operation", "operation_not_authorized", "authorization")

    ids = [item.product_id for item in request.items]
    details = catalog_service.get_active_products_by_ids(db, ids)
    products: list[ProductReference] = []
    product_details: list[ValidatedProductDetail] = []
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
        product_details.append(to_validated_product_detail(detail))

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
    # Fresh pre-application enforcement of the explicit maximum captured when the
    # proposal was registered: a client can neither raise nor drop it.
    budget_max = record.budget_max_rub
    if budget_max is not None and total > budget_max:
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
        product_details=product_details[:8],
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
