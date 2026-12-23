"""`pc-configuration` — deterministic, total-budget-aware eight-slot assembly."""

from __future__ import annotations

import re
from collections.abc import Callable
from decimal import Decimal
from typing import cast

from app.ai.uxo.requirements import (
    capacity_gb_from_values,
    noise_dba_from_values,
    parse_requirements,
)
from app.ai.uxo.schemas import (
    ApplyMode,
    BuildProposal,
    BuildSlots,
    BuildSnapshot,
    CompatibilityReport,
    ComponentRequirements,
    ProductReference,
    ProposedSlot,
    RecommendationRequirements,
    slots_signature,
)
from app.ai.uxo.skills.catalog.product_recommendation.handler import rank_candidates
from app.ai.uxo.skills.catalog.product_search.handler import SLOT_CATEGORY_SLUGS
from app.schemas.build import VALID_SLOTS, Slot

_PURPOSE_SPLIT = re.compile(r"[^\w\u0400-\u04FF]+", re.UNICODE)

# Slots where a stored noise measurement / capacity is meaningful evidence.
_NOISE_SLOTS: tuple[str, ...] = ("cooling", "case", "gpu", "psu")
_CAPACITY_SLOTS: tuple[str, ...] = ("ram", "storage")


def _purpose_tokens(purpose: str | None) -> list[str]:
    if not purpose:
        return []
    tokens = [
        token.lower()
        for token in _PURPOSE_SPLIT.split(purpose)
        if len(token) >= 3 and not token.isdigit()
    ]
    return list(dict.fromkeys(tokens))[:6]


def _eligible_pool(
    slot: Slot,
    pool: list[ProductReference],
    requirements: ComponentRequirements,
    *,
    single_slot: bool,
) -> list[ProductReference]:
    allowed_categories = SLOT_CATEGORY_SLUGS.get(slot, (slot,))
    parsed = parse_requirements(requirements.purpose)
    seen: set[int] = set()
    result: list[ProductReference] = []
    for candidate in pool:
        if candidate.product_id in seen:
            continue
        if not candidate.is_active:
            continue
        if candidate.category_slug not in allowed_categories:
            continue
        if (
            requirements.category_slug
            and candidate.category_slug != requirements.category_slug
        ):
            continue
        if requirements.in_stock_only and candidate.availability != "in_stock":
            continue
        if (
            single_slot
            and requirements.budget_rub is not None
            and candidate.price_rub > requirements.budget_rub
        ):
            continue
        values = [candidate.name, *candidate.short_specs]
        if slot in _NOISE_SLOTS and parsed.max_noise_dba is not None:
            noise = noise_dba_from_values(values)
            if noise is not None and noise > parsed.max_noise_dba:
                continue
        if slot in _CAPACITY_SLOTS and parsed.min_capacity_gb is not None:
            capacity = capacity_gb_from_values(values)
            if capacity is not None and capacity < parsed.min_capacity_gb:
                continue
        seen.add(candidate.product_id)
        result.append(candidate)
    result.sort(key=lambda item: (item.price_rub, item.product_id))
    return result


def _ranked_score_map(
    pool: list[ProductReference],
    requirements: ComponentRequirements,
    slot: str | None = None,
) -> dict[int, tuple[Decimal, int]]:
    """Deterministic preference score per product for the stated purpose."""
    parsed = parse_requirements(requirements.purpose)
    noisy_slot = slot in _NOISE_SLOTS if slot else False
    capacity_slot = slot in _CAPACITY_SLOTS if slot else False
    ranked = rank_candidates(
        pool,
        RecommendationRequirements(
            in_stock_only=requirements.in_stock_only,
            preferred_specs=_purpose_tokens(requirements.purpose),
            quiet=parsed.quiet and noisy_slot,
            max_noise_dba=parsed.max_noise_dba if noisy_slot else None,
            min_capacity_gb=parsed.min_capacity_gb if capacity_slot else None,
            workload=parsed.workload,
        ),
    )
    scores: dict[int, tuple[Decimal, int]] = {}
    for index, item in enumerate(ranked.items):
        # Higher score and lower order index are better.
        scores[item.product.product_id] = (item.score, -index)
    return scores


def _apply_mode(baseline: BuildSnapshot | None, proposed: BuildSlots) -> ApplyMode:
    if baseline is None:
        return "fill_empty"
    current = baseline.slots.as_dict()
    proposed_slots = proposed.as_dict()
    replaced = 0
    populated = 0
    for slot in VALID_SLOTS:
        old = current.get(slot)
        if old is not None:
            populated += 1
        if old is not None and proposed_slots.get(slot) not in (None, old):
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
    baseline_products: dict[int, ProductReference] | None = None,
    *,
    locale: str = "ru",
) -> BuildProposal:
    """Build a proposal using only real candidates and respecting a TOTAL budget.

    Existing baseline selections are preserved and hydrated from
    `baseline_products` when supplied. For a full configuration request,
    `requirements.budget_rub` is the total budget of the whole build (including
    preserved baseline selections), never a per-slot allowance. A single-slot
    request (`requirements.slot` set) treats the budget as the per-slot limit.
    """
    baseline_slots = (
        baseline.slots.as_dict() if baseline else {slot: None for slot in VALID_SLOTS}
    )
    baseline_refs: dict[int, ProductReference] = {
        pid: ref for pid, ref in (baseline_products or {}).items() if ref is not None
    }
    result_slots: dict[str, int | None] = dict(baseline_slots)
    chosen: dict[int, ProductReference] = {
        pid: baseline_refs[pid]
        for pid in baseline_slots.values()
        if pid is not None and pid in baseline_refs
    }

    single_slot = requirements.slot is not None
    target_slots: list[str] = (
        [str(requirements.slot)] if single_slot else list(VALID_SLOTS)
    )
    missing_targets = [slot for slot in target_slots if result_slots.get(slot) is None]
    pools = {
        slot: _eligible_pool(
            cast(Slot, slot),
            candidates.get(slot) or [],
            requirements,
            single_slot=single_slot,
        )
        for slot in missing_targets
    }
    notes: list[str] = []

    if single_slot:
        for slot in missing_targets:
            pool = pools[slot]
            if not pool:
                continue
            scores = _ranked_score_map(pool, requirements, slot)
            # Prefer the highest deterministic score; non-matching candidates keep
            # the cheapest real price order.
            best = max(
                pool,
                key=lambda item: (
                    scores.get(item.product_id, (Decimal(0), 0)),
                    -item.price_rub,
                    -item.product_id,
                ),
            )
            result_slots[slot] = best.product_id
            chosen[best.product_id] = best
    elif requirements.budget_rub is None:
        for slot in missing_targets:
            pool = pools[slot]
            if not pool:
                continue
            scores = _ranked_score_map(pool, requirements, slot)
            best = max(
                pool,
                key=lambda item: (
                    scores.get(item.product_id, (Decimal(0), 0)),
                    -item.price_rub,
                    -item.product_id,
                ),
            )
            result_slots[slot] = best.product_id
            chosen[best.product_id] = best
    else:
        budget = requirements.budget_rub
        baseline_missing_price = any(
            pid is not None and pid not in baseline_refs
            for pid in baseline_slots.values()
        )
        existing_total = sum(
            (
                baseline_refs[pid].price_rub
                for pid in baseline_slots.values()
                if pid is not None and pid in baseline_refs
            ),
            Decimal(0),
        )
        if baseline_missing_price:
            notes.append(
                "Стоимость уже выбранных деталей неизвестна — новые позиции не добавлены, "
                "чтобы не превысить бюджет."
                if locale != "en"
                else "The price of already selected parts is unknown — no new items "
                "were added to avoid exceeding the budget."
            )
        else:
            remaining = budget - existing_total
            # Pick the cheapest feasible candidate per slot, filling the cheapest
            # slots first so the total never exceeds the budget.
            base_picks = {
                slot: pools[slot][0] for slot in missing_targets if pools[slot]
            }
            ordered_slots = sorted(
                base_picks, key=lambda s: (base_picks[s].price_rub, s)
            )
            selected_new: dict[str, ProductReference] = {}
            for slot in ordered_slots:
                pick = base_picks[slot]
                if pick.price_rub <= remaining:
                    result_slots[slot] = pick.product_id
                    chosen[pick.product_id] = pick
                    selected_new[slot] = pick
                    remaining -= pick.price_rub
            # Spend the remaining budget on purpose-aware upgrades only for slots
            # filled by this proposal (never replace existing baseline selections).
            if len(selected_new) == len(missing_targets) and remaining > 0:
                for slot in missing_targets:
                    current = selected_new.get(slot)
                    if current is None:
                        continue
                    pool = pools[slot]
                    scores = _ranked_score_map(pool, requirements, slot)
                    current_score = scores.get(current.product_id, (Decimal(0), 0))
                    upgrades = [
                        candidate
                        for candidate in pool
                        if candidate.product_id != current.product_id
                        and candidate.price_rub >= current.price_rub
                        and candidate.price_rub - current.price_rub <= remaining
                        and scores.get(candidate.product_id, (Decimal(0), 0))
                        > current_score
                    ]
                    if not upgrades:
                        continue
                    best = max(
                        upgrades,
                        key=lambda item: (
                            scores.get(item.product_id, (Decimal(0), 0)),
                            -item.price_rub,
                            -item.product_id,
                        ),
                    )
                    extra = best.price_rub - current.price_rub
                    remaining -= extra
                    del chosen[current.product_id]
                    result_slots[slot] = best.product_id
                    chosen[best.product_id] = best
                    selected_new[slot] = best
            if any(result_slots.get(slot) is None for slot in VALID_SLOTS):
                notes.append(
                    "Бюджет не покрывает все восемь слотов: часть слотов оставлена пустой."
                    if locale != "en"
                    else "The budget does not cover all eight slots: some slots are "
                    "left empty."
                )

    items: list[ProposedSlot] = []
    for slot in VALID_SLOTS:
        pid = result_slots.get(slot)
        reference = chosen.get(pid) if pid is not None else None
        items.append(
            ProposedSlot(slot=slot, product_id=pid, product=reference)  # type: ignore[arg-type]
        )

    slots_model = BuildSlots(**result_slots)
    missing: list[Slot] = [
        cast(Slot, slot) for slot in VALID_SLOTS if result_slots.get(slot) is None
    ]
    total = sum((ref.price_rub for ref in chosen.values()), Decimal(0))
    signature = (
        baseline.baseline_signature if baseline else slots_signature(baseline_slots)
    )
    reason = (
        "Подбор по требованиям на основе реальных позиций каталога."
        if locale != "en"
        else "Selection based on the stated requirements and real catalog items."
    )
    if notes:
        reason = reason + " " + " ".join(notes)
    budget_max = requirements.budget_rub if requirements.slot is None else None
    return BuildProposal(
        proposal_id=f"proposal-{slots_signature(slots_model)}",
        title=(
            "Предложенная конфигурация" if locale != "en" else "Proposed configuration"
        ),
        reason=reason,
        items=items,
        missing_slots=missing,
        total_price_rub=total,
        compatibility=None,
        baseline_signature=signature,
        apply_mode=_apply_mode(baseline, slots_model),
        editing_build_id=baseline.editing_build_id if baseline else None,
        budget_max_rub=budget_max,
    )


def repair_incompatible_proposal(
    proposal: BuildProposal,
    pools: dict[str, list[ProductReference]],
    requirements: ComponentRequirements,
    check: Callable[[dict[str, int]], CompatibilityReport | None],
    *,
    max_swaps: int = 3,
    max_checks: int = 6,
) -> BuildProposal:
    """Bounded deterministic repair of an incompatible selection.

    Only conflicting slots are re-evaluated, only with candidates already in the
    verified catalog pool, and only within a fixed number of compatibility
    checks. Existing selections of other slots are preserved. A selection that
    stays incompatible is returned unchanged (never presented as compatible).
    """
    current = proposal
    slots: dict[str, int | None] = {
        str(item.slot): item.product_id for item in current.items
    }
    refs: dict[int, ProductReference] = {
        item.product_id: item.product
        for item in current.items
        if item.product_id is not None and item.product is not None
    }
    checks = 0
    for _ in range(max_swaps):
        report = current.compatibility
        if report is None or report.overall_status != "incompatible":
            return current
        conflicting = [
            str(item.slot)
            for item in report.items
            if item.status == "incompatible" and item.slot is not None
        ]
        swapped = False
        for slot in conflicting:
            if checks >= max_checks or swapped:
                break
            current_pid = slots.get(slot)
            if current_pid is None:
                continue
            current_ref = refs.get(current_pid)
            alternatives = [
                candidate
                for candidate in pools.get(slot, [])
                if candidate.product_id != current_pid
            ]
            for candidate in alternatives[:3]:
                if checks >= max_checks:
                    break
                if requirements.budget_rub is not None and requirements.slot is None:
                    new_total = (
                        current.total_price_rub
                        - (current_ref.price_rub if current_ref else Decimal(0))
                        + candidate.price_rub
                    )
                    if new_total > requirements.budget_rub:
                        continue
                trial = dict(slots)
                trial[slot] = candidate.product_id
                trial_selection = {
                    key: value for key, value in trial.items() if value is not None
                }
                checks += 1
                new_report = check(trial_selection)
                if new_report is None or new_report.overall_status == "incompatible":
                    continue
                slots = trial
                refs[candidate.product_id] = candidate
                items: list[ProposedSlot] = []
                for valid_slot in VALID_SLOTS:
                    pid = slots.get(valid_slot)
                    items.append(
                        ProposedSlot(
                            slot=cast(Slot, valid_slot),
                            product_id=pid,
                            product=refs.get(pid) if pid is not None else None,
                        )
                    )
                total = sum(
                    (
                        refs[pid].price_rub
                        for pid in slots.values()
                        if pid is not None and pid in refs
                    ),
                    Decimal(0),
                )
                current = current.model_copy(
                    update={
                        "items": items,
                        "missing_slots": [
                            valid_slot
                            for valid_slot in VALID_SLOTS
                            if slots.get(valid_slot) is None
                        ],
                        "total_price_rub": total,
                        "compatibility": new_report,
                        "proposal_id": f"proposal-{slots_signature(slots)}",
                    }
                )
                swapped = True
                break
        if not swapped:
            return current
    return current


def build_proposal_from_selection(
    selections: dict[str, int | None],
    products: dict[int, ProductReference],
    *,
    baseline: BuildSnapshot | None,
    proposal_id: str,
    title: str = "Предложенная конфигурация",
    reason: str = "",
    budget_max_rub: Decimal | None = None,
) -> BuildProposal:
    """Deterministic typed proposal from explicit validated slot ids."""
    slots_model = BuildSlots(
        **{k: v for k, v in selections.items() if k in VALID_SLOTS}
    )
    items: list[ProposedSlot] = []
    for slot in VALID_SLOTS:
        pid = slots_model.as_dict().get(slot)
        product = products.get(pid) if pid is not None else None
        items.append(
            ProposedSlot(slot=slot, product_id=pid, product=product)  # type: ignore[arg-type]
        )
    missing: list[Slot] = [
        cast(Slot, slot)
        for slot in VALID_SLOTS
        if slots_model.as_dict().get(slot) is None
    ]
    total = sum(
        (
            products[pid].price_rub
            for pid in slots_model.as_dict().values()
            if pid is not None and pid in products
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
        budget_max_rub=budget_max_rub,
    )


def minimum_complete_total(
    requirements: ComponentRequirements,
    candidates: dict[str, list[ProductReference]],
    baseline: BuildSnapshot | None = None,
    baseline_products: dict[int, ProductReference] | None = None,
) -> Decimal | None:
    """Cheapest possible complete total from the verified pools, or `None`.

    Preserved baseline selections are included at their authoritative catalog
    prices. Returns `None` when no complete configuration can exist from the
    pools (a slot has no usable candidate or its price is unknown).
    """
    baseline_slots = (
        baseline.slots.as_dict() if baseline else {slot: None for slot in VALID_SLOTS}
    )
    refs = {pid: ref for pid, ref in (baseline_products or {}).items()}
    total = Decimal(0)
    for slot in VALID_SLOTS:
        pid = baseline_slots.get(slot)
        if pid is not None:
            ref = refs.get(pid)
            if ref is None:
                return None
            total += ref.price_rub
            continue
        pool = _eligible_pool(
            cast(Slot, slot),
            candidates.get(slot) or [],
            requirements,
            single_slot=requirements.slot is not None,
        )
        if not pool:
            return None
        total += pool[0].price_rub
    return total
