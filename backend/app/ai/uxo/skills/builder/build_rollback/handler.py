"""`build-rollback` — exact inverse change set derived from a real prior snapshot."""

from __future__ import annotations

from app.ai.uxo.schemas import BuildChangeSet, BuildSnapshot, ProductReference
from app.ai.uxo.skills.builder.build_diff.handler import diff_builds


def reverse_change_set(
    validated_previous: BuildSnapshot,
    current: BuildSnapshot,
    *,
    current_products: dict[int, ProductReference] | None = None,
    previous_products: dict[int, ProductReference] | None = None,
    proposal_id: str = "rollback",
    reversal_of: str | None = None,
) -> BuildChangeSet:
    """Compute the exact inverse of the difference between `current` and `previous`.

    The proposal only restores slots that actually differ; nothing is inferred from
    conversation text. Applying it remains an explicit user action in the UI.
    """
    change_set = diff_builds(
        current,
        validated_previous,
        proposal_id=proposal_id,
        title="Возврат к предыдущей конфигурации",
        reason="Точный возврат к сохранённому снимку предыдущей конфигурации.",
        before_products=current_products,
        after_products=previous_products,
        reversal_of=reversal_of,
    )
    change_set.apply_mode = "review_replacements"
    return change_set
