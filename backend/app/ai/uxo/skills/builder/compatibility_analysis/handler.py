"""`compatibility-analysis` — the existing backend checker is the sole authority."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.ai.uxo.schemas import (
    CompatibilityItem,
    CompatibilityReport,
    slots_signature,
)
from app.schemas.build import VALID_SLOTS, Slot
from app.services import compatibility as compatibility_service

# Backend service messages are technical strings. Customer-visible wording is
# localized on the frontend from these stable structured codes.
_MESSAGE_CODES: tuple[tuple[str, str], ...] = (
    ("Required component is missing", "required_component_missing"),
    ("Product category does not match slot", "category_mismatch"),
    ("Product not available", "product_unavailable"),
    ("Invalid component slot", "invalid_slot"),
    ("Product belongs to required category", "category_ok"),
    ("A verified incompatibility was found", "incompatible_found"),
    (
        "Compatibility cannot be verified with available technical data",
        "unknown_data",
    ),
    ("All documented compatibility checks passed", "all_passed"),
)


def message_code(message: str | None) -> str | None:
    """Map one backend message to a stable reason code (never raw prose)."""
    if not message:
        return None
    text = message.strip()
    for phrase, code in _MESSAGE_CODES:
        if text == phrase:
            return code
    if (
        "must equal" in text
        or "must be listed" in text
        or "must not exceed" in text
        or "must cover" in text
    ):
        return "rule_conflict"
    return "compatibility_issue"


def _detail_dict(evidence: Any) -> dict[str, str | None]:
    return {
        "slot": getattr(evidence, "slot", None),
        "product_id": str(getattr(evidence, "product_id", "")) or None,
        "product_name": getattr(evidence, "product_name", None),
        "code": getattr(evidence, "code", None),
        "name": getattr(evidence, "name", None),
        "unit": getattr(evidence, "unit", None),
        "display_value": getattr(evidence, "display_value", None),
    }


def map_compatibility_result(result: Any) -> CompatibilityReport:
    """Convert the service verdict into the typed report without reinterpreting it."""
    items: list[CompatibilityItem] = []
    for row in result.items or []:
        slot = getattr(row, "slot", None)
        product_id = getattr(row, "product_id", 0) or None
        is_slot_check = (
            isinstance(slot, str) and slot in VALID_SLOTS and bool(product_id)
        )
        items.append(
            CompatibilityItem(
                check=f"slot_{slot}" if is_slot_check else str(slot),
                slot=slot if is_slot_check else None,
                product_id=product_id if is_slot_check else None,
                product_name=getattr(row, "product_name", None) or None,
                status=getattr(row, "status", "unknown"),
                message=getattr(row, "message", None),
                code=message_code(getattr(row, "message", None)),
                details=[
                    _detail_dict(evidence) for evidence in (row.details or [])[:8]
                ],
            )
        )
    return CompatibilityReport(
        overall_status=result.status,
        items=items[:64],
        checked_product_ids=sorted(
            {
                pid
                for pid in (
                    [getattr(i, "product_id", None) for i in result.items or []]
                )
                if pid and pid > 0
            }
        )[:8],
        source="backend",
        checked=True,
        complete=False,
    )


def check_build_selection(
    selection_ids: Mapping[str, int], deps: Any
) -> CompatibilityReport:
    """Run `compatibility.check_selections` for the given eight-slot selection."""
    clean: dict[str, int] = {}
    for slot, product_id in selection_ids.items():
        if slot not in VALID_SLOTS:
            raise ValueError(f"Unknown component slot: {slot}")
        if not isinstance(product_id, int) or product_id <= 0:
            raise ValueError(f"Invalid product id for slot {slot}")
        clean[slot] = product_id

    result = compatibility_service.check_selections(deps.db, clean)
    report = map_compatibility_result(result)
    # Record exactly which products were checked (all supplied ids), not only
    # rows that passed the slot validation.
    checked = sorted(set(clean.values()))
    report.checked_product_ids = checked[:8]
    # Build completeness is separate from component compatibility: a valid
    # storage category never proves that the whole build is compatible.
    missing = [slot for slot in VALID_SLOTS if slot not in clean]
    report.missing_slots = missing[:8]  # type: ignore[assignment]
    report.complete = len(missing) == 0
    report.checked = True
    return report


def build_slot_map(selection_ids: Mapping[str, int | None]) -> dict[str, int]:
    """Only positive ids participate in a check."""
    return {
        slot: int(pid)
        for slot, pid in selection_ids.items()
        if slot in VALID_SLOTS and isinstance(pid, int) and pid > 0
    }


def missing_slots_of(selection_ids: Mapping[str, int | None]) -> list[Slot]:
    return [
        slot  # type: ignore[misc]
        for slot in VALID_SLOTS
        if not selection_ids.get(slot)
    ]


def signature_of(selection_ids: dict[str, int | None]) -> str:
    return slots_signature(selection_ids)
