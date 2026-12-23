"""`build-upgrade` — explicit add/replace/remove change set from a verified baseline."""

from __future__ import annotations

from app.ai.uxo.schemas import BuildChangeSet, BuildSnapshot, ProductReference
from app.ai.uxo.skills.builder.build_diff.handler import (
    diff_builds,
    snapshot_with_slots,
)
from app.schemas.build import VALID_SLOTS


def propose_upgrades(
    baseline: BuildSnapshot,
    candidates: dict[str, ProductReference | None],
    *,
    proposal_id: str = "upgrade",
    title: str = "Предлагаемые изменения",
    reason: str = "",
    baseline_products: dict[int, ProductReference] | None = None,
) -> BuildChangeSet:
    """Create a reversible change set; slots not listed stay untouched."""
    after_slots = baseline.slots.as_dict()
    before_products: dict[int, ProductReference] = {
        pid: ref for pid, ref in (baseline_products or {}).items() if ref is not None
    }
    after_products: dict[int, ProductReference] = dict(before_products)
    for slot, product in candidates.items():
        if slot not in VALID_SLOTS:
            raise ValueError(f"Unknown component slot: {slot}")
        if product is None:
            old_id = after_slots.get(slot)
            after_slots[slot] = None
            if old_id is not None:
                after_products.pop(old_id, None)
            continue
        old_id = after_slots.get(slot)
        after_slots[slot] = product.product_id
        if old_id is not None and old_id != product.product_id:
            after_products.pop(old_id, None)
        after_products[product.product_id] = product

    after = snapshot_with_slots(
        after_slots,
        source="proposed",
        editing_build_id=baseline.editing_build_id,
        owner_scope=baseline.owner_scope,
    )
    return diff_builds(
        baseline,
        after,
        proposal_id=proposal_id,
        title=title,
        reason=reason,
        before_products=before_products,
        after_products=after_products,
    )
