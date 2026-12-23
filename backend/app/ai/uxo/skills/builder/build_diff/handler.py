"""`build-diff` — deterministic eight-slot before/after diff."""

from __future__ import annotations

from decimal import Decimal
from typing import Literal

from app.ai.uxo.schemas import (
    BuildChange,
    BuildChangeSet,
    BuildSnapshot,
    ProductReference,
    slots_signature,
)
from app.schemas.build import VALID_SLOTS


def diff_builds(
    before: BuildSnapshot,
    after: BuildSnapshot,
    *,
    proposal_id: str = "changeset",
    title: str = "Изменения конфигурации",
    reason: str = "",
    before_products: dict[int, ProductReference] | None = None,
    after_products: dict[int, ProductReference] | None = None,
    reversal_of: str | None = None,
) -> BuildChangeSet:
    """Compare the eight named slots; unchanged slots never appear."""
    before_map = before.slots.as_dict()
    after_map = after.slots.as_dict()
    old_refs = before_products or {}
    new_refs = after_products or {}

    changes: list[BuildChange] = []
    for slot in VALID_SLOTS:
        old_id = before_map.get(slot)
        new_id = after_map.get(slot)
        if old_id == new_id:
            continue
        if old_id is None and new_id is not None:
            operation: Literal["add", "replace", "remove"] = "add"
        elif old_id is not None and new_id is None:
            operation = "remove"
        else:
            operation = "replace"
        changes.append(
            BuildChange(
                slot=slot,  # type: ignore[arg-type]
                operation=operation,
                old_product_id=old_id,
                new_product_id=new_id,
                old_product=old_refs.get(old_id) if old_id else None,
                new_product=new_refs.get(new_id) if new_id else None,
                reason=reason,
            )
        )

    def total(
        refs: dict[int, ProductReference], slots: dict[str, int | None]
    ) -> Decimal | None:
        ids = [slots[s] for s in VALID_SLOTS if slots.get(s)]
        if not ids:
            return None
        if not all(pid in refs for pid in ids if pid is not None):
            return None
        return sum((refs[pid].price_rub for pid in ids if pid is not None), Decimal(0))

    return BuildChangeSet(
        proposal_id=proposal_id,
        title=title,
        reason=reason,
        baseline_signature=before.baseline_signature,
        changes=changes,
        total_before=total(old_refs, before_map),
        total_after=total(new_refs, after_map),
        reversal_of=reversal_of,
        apply_mode="review_replacements",
    )


def snapshot_with_slots(
    slots: dict[str, int | None],
    *,
    source: str = "proposed",
    editing_build_id: int | None = None,
    owner_scope: str = "guest",
) -> BuildSnapshot:
    from app.ai.uxo.schemas import BuildSlots

    return BuildSnapshot(
        slots=BuildSlots(**{k: v for k, v in slots.items() if k in VALID_SLOTS}),
        baseline_signature=slots_signature(slots),
        editing_build_id=editing_build_id,
        owner_scope=owner_scope,
        source=source,  # type: ignore[arg-type]
    )
