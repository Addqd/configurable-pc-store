"""`pc-configuration` — deterministic eight-slot configuration assembly."""

from __future__ import annotations

from decimal import Decimal
from typing import cast

from app.ai.schemas import (
    ApplyMode,
    BuildProposal,
    BuildSlots,
    BuildSnapshot,
    ComponentRequirements,
    ProductReference,
    ProposedSlot,
    slots_signature,
)
from app.ai.skills.catalog.product_search.handler import SLOT_CATEGORY_SLUGS
from app.schemas.build import VALID_SLOTS, Slot


def _pick_candidate(
    candidates: list[ProductReference], *, in_stock_only: bool, budget: Decimal | None
) -> ProductReference | None:
    usable = [c for c in candidates if c.is_active]
    if in_stock_only:
        usable = [c for c in usable if c.availability == "in_stock"]
    if not usable:
        return None
    if budget is not None:
        affordable = [c for c in usable if c.price_rub <= budget]
        if affordable:
            usable = affordable
    usable.sort(key=lambda c: (c.price_rub, c.product_id))
    return usable[0]


def _apply_mode(baseline: BuildSnapshot | None, proposed: BuildSlots) -> ApplyMode:
    if baseline is None:
        return "fill_empty"
    current = baseline.slots.as_dict()
    replaced = 0
    populated = 0
    for slot in VALID_SLOTS:
        old = current.get(slot)
        if old is not None:
            populated += 1
        if old is not None and proposed.as_dict().get(slot) not in (None, old):
            replaced += 1
    if replaced == 0:
        return "fill_empty" if populated < 8 else "review_replacements"
    if replaced >= populated > 0:
        return "replace_all_with_confirmation"
    return "review_replacements"


def construct_build(
    requirements: ComponentRequirements,
    candidates: dict[str, list[ProductReference]],
    baseline: BuildSnapshot | None = None,
) -> BuildProposal:
    """Build a proposal using only real candidates; existing selections are preserved."""
    baseline_slots = (
        baseline.slots.as_dict() if baseline else {slot: None for slot in VALID_SLOTS}
    )
    result_slots: dict[str, int | None] = dict(baseline_slots)
    chosen: dict[int, ProductReference] = {}

    slot_order = [requirements.slot] if requirements.slot else list(VALID_SLOTS)
    for slot in slot_order:
        if slot is None:
            continue
        current_id = result_slots.get(slot)
        if current_id is not None:
            # Never silently replace an existing selection during construction.
            continue
        pool = candidates.get(slot) or []
        allowed_categories = SLOT_CATEGORY_SLUGS.get(slot, (slot,))
        pool = [c for c in pool if c.category_slug in allowed_categories]
        if requirements.category_slug:
            pool = [c for c in pool if c.category_slug == requirements.category_slug]
        pick = _pick_candidate(
            pool,
            in_stock_only=requirements.in_stock_only,
            budget=requirements.budget_rub,
        )
        if pick is not None:
            result_slots[slot] = pick.product_id
            chosen[pick.product_id] = pick

    items: list[ProposedSlot] = []
    for slot in VALID_SLOTS:
        pid = result_slots.get(slot)
        reference = chosen.get(pid) if pid is not None else None
        items.append(ProposedSlot(slot=slot, product=reference))  # type: ignore[arg-type]

    slots_model = BuildSlots(**result_slots)
    missing: list[Slot] = [
        cast(Slot, slot) for slot in VALID_SLOTS if result_slots.get(slot) is None
    ]
    total = sum((ref.price_rub for ref in chosen.values()), Decimal(0))
    signature = (
        baseline.baseline_signature if baseline else slots_signature(baseline_slots)
    )
    return BuildProposal(
        proposal_id=f"proposal-{slots_signature(slots_model)}",
        title="Предложенная конфигурация",
        reason="Подбор по требованиям на основе реальных позиций каталога.",
        items=items,
        missing_slots=missing,
        total_price_rub=total,
        compatibility=None,
        baseline_signature=signature,
        apply_mode=_apply_mode(baseline, slots_model),
        editing_build_id=baseline.editing_build_id if baseline else None,
    )


def build_proposal_from_selection(
    selections: dict[str, int | None],
    products: dict[int, ProductReference],
    *,
    baseline: BuildSnapshot | None,
    proposal_id: str,
    title: str = "Предложенная конфигурация",
    reason: str = "",
) -> BuildProposal:
    """Deterministic typed proposal from explicit validated slot ids."""
    slots_model = BuildSlots(
        **{k: v for k, v in selections.items() if k in VALID_SLOTS}
    )
    items: list[ProposedSlot] = []
    referenced: list[str] = []
    for slot in VALID_SLOTS:
        pid = slots_model.as_dict().get(slot)
        product = products.get(pid) if pid is not None else None
        if product is not None:
            referenced.append(slot)
        items.append(ProposedSlot(slot=slot, product=product))  # type: ignore[arg-type]
    missing: list[Slot] = [
        cast(Slot, slot)
        for slot in VALID_SLOTS
        if slots_model.as_dict().get(slot) is None
    ]
    total = sum(
        (
            products[pid].price_rub
            for pid in slots_model.as_dict().values()
            if pid in products
        ),
        Decimal(0),
    )
    baseline_signature = (
        baseline.baseline_signature if baseline else slots_signature(slots_model)
    )
    return BuildProposal(
        proposal_id=proposal_id,
        title=title,
        reason=reason,
        items=items,
        missing_slots=missing,
        total_price_rub=total,
        compatibility=None,
        baseline_signature=baseline_signature,
        apply_mode=_apply_mode(baseline, slots_model),
        editing_build_id=baseline.editing_build_id if baseline else None,
    )
