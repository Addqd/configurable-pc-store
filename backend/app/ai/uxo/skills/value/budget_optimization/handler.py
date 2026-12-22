"""`budget-optimization` — deterministic budget fit over valid candidates only."""

from __future__ import annotations

from decimal import Decimal

from app.ai.uxo.schemas import (
    BudgetOption,
    BudgetOptions,
    ProductReference,
    ProposedSlot,
)
from app.schemas.build import VALID_SLOTS


def _cheapest_in_slot(options: list[ProductReference]) -> ProductReference | None:
    usable = [p for p in options if p.is_active and p.availability == "in_stock"]
    usable.sort(key=lambda p: (p.price_rub, p.product_id))
    return usable[0] if usable else None


def _option(
    slots: dict[str, ProductReference], budget: Decimal, note: str = ""
) -> BudgetOption:
    total = sum((p.price_rub for p in slots.values()), Decimal(0))
    return BudgetOption(
        selected=[
            ProposedSlot(slot=slot, product=slots[slot])  # type: ignore[arg-type]
            for slot in VALID_SLOTS
            if slot in slots
        ],
        total_price_rub=total.quantize(Decimal("0.01")),
        remaining_rub=(budget - total).quantize(Decimal("0.01")),
        within_budget=total <= budget,
        notes=[note] if note else [],
    )


def optimize_within_budget(
    candidates: dict[str, list[ProductReference]] | list[ProductReference],
    budget: Decimal,
) -> BudgetOptions:
    """Select only valid, purchasable items; report honest budget feasibility."""
    if isinstance(candidates, list):
        usable = [p for p in candidates if p.is_active and p.availability == "in_stock"]
        usable.sort(key=lambda p: (p.price_rub, p.product_id))
        if not usable:
            return BudgetOptions(
                budget_rub=budget, minimal_feasible=None, recommended=None
            )
        cheapest = usable[0]
        minimal = BudgetOption(
            selected=[],
            total_price_rub=cheapest.price_rub,
            remaining_rub=(budget - cheapest.price_rub).quantize(Decimal("0.01")),
            within_budget=cheapest.price_rub <= budget,
            notes=[f"cheapest:{cheapest.product_id}"],
        )
        fitting = [p for p in usable if p.price_rub <= budget]
        recommended = (
            BudgetOption(
                selected=[],
                total_price_rub=fitting[-1].price_rub,
                remaining_rub=(budget - fitting[-1].price_rub).quantize(
                    Decimal("0.01")
                ),
                within_budget=True,
                notes=[f"top_within_budget:{fitting[-1].product_id}"],
            )
            if fitting
            else minimal
        )
        return BudgetOptions(
            budget_rub=budget,
            minimal_feasible=minimal,
            recommended=recommended,
            options=[minimal, recommended],
        )

    minimal_slots: dict[str, ProductReference] = {}
    pools: dict[str, list[ProductReference]] = {}
    for slot in VALID_SLOTS:
        pool = [
            p
            for p in candidates.get(slot, [])
            if p.is_active and p.availability == "in_stock"
        ]
        pool.sort(key=lambda p: (p.price_rub, p.product_id))
        if pool:
            pools[slot] = pool
            pick = _cheapest_in_slot(pool)
            if pick is not None:
                minimal_slots[slot] = pick

    if not minimal_slots:
        return BudgetOptions(budget_rub=budget, minimal_feasible=None, recommended=None)

    minimal = _option(
        minimal_slots, budget, "Минимальная стоимость из доступных позиций"
    )
    recommended_slots = dict(minimal_slots)
    remaining = budget - minimal.total_price_rub
    deltas: list[tuple[Decimal, str, ProductReference]] = []
    for slot, pool in pools.items():
        current = minimal_slots[slot]
        for candidate in pool:
            if candidate.product_id == current.product_id:
                continue
            extra = candidate.price_rub - current.price_rub
            if extra >= 0:
                deltas.append((extra, slot, candidate))
    deltas.sort(key=lambda item: (item[0], item[2].product_id))
    for extra, slot, candidate in deltas:
        if extra <= remaining:
            current = recommended_slots[slot]
            remaining -= extra
            recommended_slots[slot] = candidate
            # Only one upgrade per slot keeps the result predictable.
            deltas = [d for d in deltas if d[1] != slot]

    recommended = _option(
        recommended_slots,
        budget,
        "Рекомендуемый вариант с использованием доступного остатка бюджета",
    )
    options = [minimal]
    if recommended.total_price_rub != minimal.total_price_rub:
        options.append(recommended)
    return BudgetOptions(
        budget_rub=budget,
        minimal_feasible=minimal,
        recommended=recommended,
        options=options[:4],
    )
