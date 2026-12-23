"""`upgrade-evaluation` — exact price delta and constraint check for a change set."""

from __future__ import annotations

from decimal import Decimal

from app.ai.uxo.schemas import (
    BuildChangeSet,
    BuildSnapshot,
    MoneyDelta,
    UpgradeAssessment,
)
from app.schemas.build import VALID_SLOTS


def money_delta(before: Decimal, after: Decimal) -> MoneyDelta:
    before_q = before.quantize(Decimal("0.01"))
    after_q = after.quantize(Decimal("0.01"))
    delta = (after_q - before_q).quantize(Decimal("0.01"))
    direction = "unchanged"
    if delta > 0:
        direction = "increase"
    elif delta < 0:
        direction = "decrease"
    percent: Decimal | None = None
    if before_q > 0:
        percent = (delta / before_q * Decimal(100)).quantize(Decimal("0.01"))
    return MoneyDelta(
        before_rub=before_q,
        after_rub=after_q,
        delta_rub=delta,
        direction=direction,  # type: ignore[arg-type]
        percent_change=percent,
    )


def _total(snapshot: BuildSnapshot, prices: dict[int, Decimal]) -> Decimal:
    slots = snapshot.slots.as_dict()
    return sum(
        (prices[pid] for pid in slots.values() if pid is not None and pid in prices),
        Decimal(0),
    )


def evaluate_upgrade(
    before: BuildSnapshot | BuildChangeSet,
    after: BuildSnapshot | None,
    prices: dict[int, Decimal],
    *,
    budget_rub: Decimal | None = None,
) -> UpgradeAssessment:
    """Compute delta from real prices; missing prices stay unquantified."""
    notes: list[str] = []
    changed_slots: list[str] = []

    if isinstance(before, BuildChangeSet):
        total_before = before.total_before
        total_after = before.total_after
        changed_slots = [change.slot for change in before.changes]
        if total_before is None or total_after is None:
            notes.append("Не для всех изменённых слотов известны цены")
            total_before = total_before or _total_from_changes(before, prices, old=True)
            total_after = total_after or _total_from_changes(before, prices, old=False)
    else:
        if after is None:
            raise ValueError("After snapshot is required")
        total_before = _total(before, prices)
        total_after = _total(after, prices)
        before_slots = before.slots.as_dict()
        after_slots = after.slots.as_dict()
        changed_slots = [
            slot
            for slot in VALID_SLOTS
            if before_slots.get(slot) != after_slots.get(slot)
        ]

    delta = money_delta(total_before or Decimal(0), total_after or Decimal(0))
    constraints_met: bool | None = None
    if budget_rub is not None:
        constraints_met = (total_after or Decimal(0)) <= budget_rub
        if not constraints_met:
            notes.append("Новая стоимость превышает бюджет")
    return UpgradeAssessment(
        delta=delta,
        changed_slots=changed_slots[:8],  # type: ignore[arg-type]
        constraints_met=constraints_met,
        notes=notes[:6],
    )


def _total_from_changes(
    change_set: BuildChangeSet, prices: dict[int, Decimal], *, old: bool
) -> Decimal:
    total = Decimal(0)
    for change in change_set.changes:
        pid = change.old_product_id if old else change.new_product_id
        if pid is not None and pid in prices:
            total += prices[pid]
    return total
