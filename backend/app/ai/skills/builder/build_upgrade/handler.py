"""`build-upgrade` — explicit add/replace/remove change set from a verified baseline."""

from __future__ import annotations

from app.ai.schemas import BuildChangeSet, BuildSnapshot, ProductReference
from app.ai.skills.builder.build_diff.handler import diff_builds, snapshot_with_slots
from app.schemas.build import VALID_SLOTS


def propose_upgrades(
    baseline: BuildSnapshot,
    candidates: dict[str, ProductReference | None],
    *,
    proposal_id: str = "upgrade",
    title: str = "Предлагаемые изменения",
    reason: str = "",
) -> BuildChangeSet:
    """Create a reversible change set; slots not listed stay untouched."""
    after_slots = baseline.slots.as_dict()
    after_products: dict[int, ProductReference] = {}
    for slot, product in candidates.items():
        if slot not in VALID_SLOTS:
            raise ValueError(f"Unknown component slot: {slot}")
        if product is None:
            after_slots[slot] = None
            continue
        after_slots[slot] = product.product_id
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
        after_products=after_products,
    )
