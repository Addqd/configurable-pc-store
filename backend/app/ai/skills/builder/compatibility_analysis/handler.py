"""`compatibility-analysis` — the existing backend checker is the sole authority."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.ai.schemas import (
    CompatibilityItem,
    CompatibilityReport,
    slots_signature,
)
from app.schemas.build import VALID_SLOTS
from app.services import compatibility as compatibility_service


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
    return report


def signature_of(selection_ids: dict[str, int | None]) -> str:
    return slots_signature(selection_ids)
