"""Reconciliation of a prepared proposal against the actual stored state (§9).

The card always shows the truth: the state is derived from the current database
values, never from what the model said. For every touched field exactly one of
three things is true:

* `target` — the stored value already equals the intended one;
* `source` — the stored value still equals the original one;
* `third`  — somebody else wrote a different value; it is never overwritten.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from app.ai.bao.proposals import FIELD_LABELS, ProposalRecord
from app.ai.bao.schemas import ProposalChange, ProposalState, ProposalView

FieldState = Literal["target", "source", "third"]


def flatten_fields(values: dict[str, Any]) -> dict[str, Any]:
    """Flatten `characteristics` into one comparable entry per characteristic code."""
    flat: dict[str, Any] = {}
    for key, value in values.items():
        if key == "characteristics" and isinstance(value, dict):
            for code, spec in value.items():
                flat[f"characteristics.{code}"] = spec
        else:
            flat[key] = value
    return flat


def unflatten_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Inverse of `flatten_fields`, ready for `product_update_model`."""
    nested: dict[str, Any] = {}
    characteristics: dict[str, Any] = {}
    for key, value in fields.items():
        if key.startswith("characteristics."):
            characteristics[key.split(".", 1)[1]] = value
        else:
            nested[key] = value
    if characteristics:
        nested["characteristics"] = characteristics
    return nested


def classify(
    before: dict[str, Any], after: dict[str, Any], current: dict[str, Any]
) -> dict[str, FieldState]:
    """Classify every touched field of one entity against the current value."""
    flat_before = flatten_fields(before)
    flat_after = flatten_fields(after)
    flat_current = flatten_fields(current)
    result: dict[str, FieldState] = {}
    for field_name in sorted(set(flat_before) | set(flat_after)):
        live = flat_current.get(field_name)
        if field_name in flat_after and live == flat_after[field_name]:
            result[field_name] = "target"
        elif field_name in flat_before and live == flat_before[field_name]:
            result[field_name] = "source"
        else:
            result[field_name] = "third"
    return result


def derive_state(
    record: ProposalRecord, classification: dict[str, dict[str, FieldState]]
) -> ProposalState:
    """Overall proposal state from the per-entity field classification."""
    now = time.monotonic()
    if record.expired(now):
        return "expired"
    states = [value for fields in classification.values() for value in fields.values()]
    if not states:
        return "applied" if record.applied else "unchanged"
    if any(value == "third" for value in states):
        return "conflict"
    if record.applied:
        if all(value == "target" for value in states):
            return "applied"
        if all(value == "source" for value in states):
            return "undone"
        return "restorable"
    if all(value == "target" for value in states):
        return "unchanged"
    return "ready"


def allowed_actions(
    state: ProposalState, record: ProposalRecord
) -> list[Literal["apply", "undo", "restore", "discard"]]:
    """Actions the card may offer for the derived state."""
    if state in ("expired", "discarded"):
        return []
    if state == "ready":
        return ["apply", "discard"]
    if state in ("undone", "restorable"):
        return ["apply", "discard"]
    if state == "applied":
        return ["undo"]
    if state == "partial":
        return ["undo", "discard"]
    if state == "unchanged":
        return ["discard"]
    return ["discard"]


def view_of(
    record: ProposalRecord,
    state: ProposalState,
    *,
    note: str | None = None,
    applied_count: int | None = None,
    conflict_count: int | None = None,
) -> ProposalView:
    """Safe projection of one proposal for the browser and the model."""
    return ProposalView(
        block_id=f"proposal_{record.proposal_id[-6:]}",
        proposal_id=record.proposal_id,
        revision=record.revision,
        state=state,
        operation=record.operation,
        target=record.target,
        changes=record.changes,
        allowed_actions=allowed_actions(state, record),
        note=note if note is not None else record.note,
        expires_at=_expires_at(record),
        result_product_id=record.applied_entities.get("product_id"),
        result_review_id=record.applied_entities.get("review_id"),
        applied_count=applied_count,
        conflict_count=conflict_count,
    )


def build_changes(
    operation: str, before: dict[str, Any], after: dict[str, Any]
) -> list[ProposalChange]:
    """Human-readable `было → станет` rows for the card (only differing fields)."""
    flat_before = flatten_fields(before)
    flat_after = flatten_fields(after)
    changes: list[ProposalChange] = []
    for field_name in sorted(set(flat_before) | set(flat_after)):
        old = flat_before.get(field_name)
        new = flat_after.get(field_name)
        if old == new:
            continue
        label = FIELD_LABELS.get(field_name.split(".", 1)[0], field_name)
        if field_name.startswith("characteristics."):
            code = field_name.split(".", 1)[1]
            label = f"Характеристика {code}"
        changes.append(
            ProposalChange(
                field=field_name,
                label=label,
                before=_display(old),
                after=_display(new),
                unit="₽" if field_name == "price" else None,
            )
        )
    return changes


def _expires_at(record: ProposalRecord) -> datetime | None:
    remaining = record.expires_at - time.monotonic()
    if remaining <= 0:
        return None
    return datetime.now(UTC) + timedelta(seconds=remaining)


def _display(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, tuple) and value and value[0] == "options":
        return ", ".join(f"#{option_id}×{quantity}" for option_id, quantity in value[1])
    if isinstance(value, tuple) and value and value[0] == "dimensions":
        return " × ".join(str(part) for part in value[1])
    if isinstance(value, tuple) and value and value[0] in ("numeric", "value"):
        return value[1]
    if isinstance(value, tuple) and value and value[0] == "empty":
        return None
    return value


__all__ = [
    "FieldState",
    "allowed_actions",
    "build_changes",
    "classify",
    "derive_state",
    "flatten_fields",
    "unflatten_fields",
    "view_of",
]
