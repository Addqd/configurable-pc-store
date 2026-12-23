"""`build-review` — owner-scoped read and deterministic assessment of a build."""

from __future__ import annotations

from typing import Any, cast

from sqlalchemy import select

from app.ai.uxo.schemas import (
    BuildReview,
    BuildSlots,
    BuildSnapshot,
    slots_signature,
)
from app.ai.uxo.skills.builder.compatibility_analysis.handler import (
    check_build_selection,
)
from app.models import SavedBuildItem
from app.schemas.build import VALID_SLOTS, Slot
from app.services import build_service
from app.services import catalog as catalog_service


def _review_snapshot(snapshot: BuildSnapshot, deps: Any) -> BuildReview:
    selection = {
        slot: pid for slot, pid in snapshot.slots.as_dict().items() if pid is not None
    }
    missing: list[Slot] = [
        cast(Slot, slot)
        for slot in VALID_SLOTS
        if snapshot.slots.as_dict().get(slot) is None
    ]
    report = check_build_selection(selection, deps)
    issues: list[str] = []
    suggestions: list[str] = []
    for item in report.items:
        if item.status == "incompatible":
            issues.append(f"{item.check}: {item.message or 'incompatible'}")
        elif item.status == "unknown":
            issues.append(f"{item.check}: unknown")
    if missing:
        issues.append("missing_slots: " + ", ".join(missing))
        suggestions.append("Заполните пустые слоты: " + ", ".join(missing))
    checked = catalog_service.get_active_products_by_ids(
        deps.db, list(selection.values())
    )
    for slot, pid in selection.items():
        if pid not in checked:
            issues.append(f"{slot}: product {pid} is unavailable")
            suggestions.append(f"Замените недоступный компонент в слоте {slot}")
    if report.overall_status == "compatible" and not missing:
        suggestions.append("Все документированные проверки совместимости пройдены")
    return BuildReview(
        snapshot=snapshot,
        compatibility=report,
        missing_slots=missing,
        issues=issues[:8],
        suggestions=suggestions[:6],
    )


def review_build(snapshot_or_owned_id: BuildSnapshot | int, deps: Any) -> BuildReview:
    """Review either the validated current draft or one owner-scoped saved build."""
    if isinstance(snapshot_or_owned_id, BuildSnapshot):
        return _review_snapshot(snapshot_or_owned_id, deps)

    user = getattr(deps, "user", None)
    if user is None:
        raise PermissionError("Authentication required to read saved builds")
    build = build_service.get_build(deps.db, int(snapshot_or_owned_id), user.id)
    if build is None:
        raise LookupError("Saved build not found")
    rows = deps.db.scalars(
        select(SavedBuildItem)
        .where(SavedBuildItem.build_id == build.id)
        .order_by(SavedBuildItem.slot)
    ).all()
    slots: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    for row in rows:
        if row.slot in slots:
            slots[row.slot] = row.product_id
    snapshot = BuildSnapshot(
        slots=BuildSlots(**slots),
        baseline_signature=slots_signature(slots),
        editing_build_id=build.id,
        owner_scope=f"user:{user.id}",
        source="saved_build",
    )
    return _review_snapshot(snapshot, deps)
