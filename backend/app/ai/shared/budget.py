"""Shared aggregate run budget used by every agent domain.

Both agent domains (UXO and BAO) own a per-request budget with the same numeric
contract: a wall-clock deadline, an aggregate ceiling of provider requests and
tool calls, and per-specialist delegation slots. `app.ai.shared.model` charges
every real provider attempt through this contract, so an incompatible budget
implementation would break model execution before any provider dispatch.

Nothing here knows about roles, tools, builds or administrative rights: only the
accounting contract and the typed budget exceptions live in `shared`.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any

from pydantic_ai.exceptions import ModelAPIError


class AggregateBudgetExceededError(ModelAPIError):
    """Whole-request execution budget (all agents combined) is exhausted."""

    def __init__(self, message: str = "Aggregate run budget exceeded") -> None:
        super().__init__("deepseek", message)


class RunDeadlineExceeded(ModelAPIError):
    """The whole-request deadline passed before the next provider request."""

    def __init__(self, message: str = "Run deadline exceeded") -> None:
        super().__init__("deepseek", message)


@dataclass
class RunBudgetBase:
    """Thread-safe wall-clock, aggregate and delegation accounting of one run.

    Subclasses configure the domain limits and the domain-specific delegation
    refusal type; the accounting itself stays identical so the shared model
    wrapper can charge any domain budget with exactly the same contract.
    """

    timeout_seconds: float = 60.0
    max_total_requests: int = 60
    max_total_tool_calls: int = 90
    max_delegations: int = 4
    started_at: float = field(default_factory=time.monotonic)
    requests_used: int = 0
    tool_calls_used: int = 0
    # target -> "running" | "succeeded" | "failed"
    delegations: dict[str, str] = field(default_factory=dict)
    _lock: threading.Lock = field(
        default_factory=threading.Lock, repr=False, compare=False
    )

    def elapsed(self) -> float:
        return time.monotonic() - self.started_at

    def remaining(self) -> float:
        return max(0.0, self.timeout_seconds - self.elapsed())

    def deadline_at(self) -> float:
        return self.started_at + self.timeout_seconds

    def expired(self) -> bool:
        return self.remaining() <= 0.0

    def check_model_request_capacity(self, *, reserve_seconds: float = 0.0) -> None:
        """Non-mutating check so a refusal never charges an undispatched attempt."""
        with self._lock:
            if self.remaining() <= reserve_seconds:
                raise RunDeadlineExceeded()
            if self.requests_used >= self.max_total_requests:
                raise AggregateBudgetExceededError(
                    "Aggregate model request budget for this request reached"
                )

    def charge_model_request(self, *, reserve_seconds: float = 0.0) -> int:
        """Count exactly one provider attempt or raise a typed budget error."""
        with self._lock:
            if self.remaining() <= reserve_seconds:
                raise RunDeadlineExceeded()
            if self.requests_used >= self.max_total_requests:
                raise AggregateBudgetExceededError(
                    "Aggregate model request budget for this request reached"
                )
            self.requests_used += 1
            return self.requests_used

    def charge_tool_call(self) -> int:
        with self._lock:
            if self.tool_calls_used >= self.max_total_tool_calls:
                raise AggregateBudgetExceededError(
                    "Aggregate tool call budget for this request reached"
                )
            self.tool_calls_used += 1
            return self.tool_calls_used

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "requests_used": self.requests_used,
                "max_total_requests": self.max_total_requests,
                "tool_calls_used": self.tool_calls_used,
                "max_total_tool_calls": self.max_total_tool_calls,
                "remaining_seconds": round(self.remaining(), 2),
                "elapsed_seconds": round(self.elapsed(), 2),
                "delegations": dict(self.delegations),
            }

    def complete_delegation(self, target: str, *, success: bool) -> None:
        with self._lock:
            if self.delegations.get(target) == "running":
                self.delegations[target] = "succeeded" if success else "failed"

    def state_of(self, target: str) -> str | None:
        with self._lock:
            return self.delegations.get(target)

    def _reserve_slot(self, target: str, reject: Any) -> None:
        """Reserve one specialist slot or raise the domain refusal produced by `reject`."""
        with self._lock:
            if self.remaining() <= 0.0:
                raise reject("deadline_exceeded", "Run time budget exceeded")
            state = self.delegations.get(target)
            if state == "failed":
                raise reject(
                    "already_failed",
                    f"The {target} specialist already failed in this run",
                )
            if state in ("running", "succeeded"):
                raise reject(
                    "already_attempted",
                    f"The {target} specialist was already invoked",
                )
            if len(self.delegations) >= self.max_delegations:
                raise reject("budget_exceeded", "Specialist delegation budget exceeded")
            self.delegations[target] = "running"


__all__ = [
    "AggregateBudgetExceededError",
    "RunBudgetBase",
    "RunDeadlineExceeded",
]
