"""`agent-coordination` — bounded, loop-free specialist delegation."""

from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.ai.uxo.guards import DelegationBudgetExceeded, DelegationRejected, RunBudget
from app.ai.uxo.schemas import SpecialistId


@dataclass
class SpecialistResults:
    results: dict[str, Any] = field(default_factory=dict)
    errors: dict[str, str] = field(default_factory=dict)
    invoked: list[SpecialistId] = field(default_factory=list)


def ensure_delegation_allowed(budget: RunBudget, target: SpecialistId) -> None:
    """Reserve one specialist invocation or raise `DelegationRejected`."""
    if target not in ("catalog", "builder", "value"):
        raise DelegationRejected("invalid_target", "Unknown specialist")
    budget.reserve_delegation(target)


def complete_delegation(
    budget: RunBudget, target: SpecialistId, *, success: bool
) -> None:
    """Mark a previously reserved specialist invocation as succeeded/failed."""
    budget.complete_delegation(target, success=success)


async def execute_plan(
    plan: list[SpecialistId],
    delegates: Mapping[SpecialistId, Callable[[Any], Any | Awaitable[Any]]],
    deps: Any,
) -> SpecialistResults:
    """Execute a validated plan in order, respecting the run budget and duplicates."""
    result = SpecialistResults()
    budget: RunBudget = getattr(deps, "budget", None) or RunBudget()
    seen: set[SpecialistId] = set()
    for target in plan:
        if target in seen:
            continue
        seen.add(target)
        try:
            ensure_delegation_allowed(budget, target)
        except DelegationBudgetExceeded as exc:
            result.errors[target] = str(exc)
            continue
        delegate = delegates.get(target)
        if delegate is None:
            budget.complete_delegation(target, success=False)
            result.errors[target] = "Specialist is not registered"
            continue
        try:
            value = delegate(deps)
            if inspect.isawaitable(value):
                value = await value
        except Exception as exc:
            budget.complete_delegation(target, success=False)
            result.errors[target] = type(exc).__name__
            continue
        budget.complete_delegation(target, success=True)
        result.results[target] = value
        result.invoked.append(target)
    return result
