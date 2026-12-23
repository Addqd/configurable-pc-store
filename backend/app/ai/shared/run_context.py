"""Shared run identity, deadline, cancellation and model-call accounting.

Domain-agnostic infrastructure used by both agent domains (UXO and BAO):

* `RunContextInfo` carries the run id, locale, wall-clock deadline, cancellation
  flag and counters of exactly one request. It holds no business knowledge.
* `ModelCallDiagnostics` and `ModelRequestGate` are the per-attempt provider
  accounting attached to every real model call by `app.ai.shared.model`.

Nothing here knows about roles, tools, builds or administrative rights.
"""

from __future__ import annotations

import contextvars
import threading
import time
from dataclasses import dataclass, field
from typing import Any, ClassVar, Protocol

from pydantic_ai.exceptions import ModelAPIError

from app.ai.shared.concurrency import UXO_DOMAIN, ExecutionDomain


class ModelBudgetExceededError(ModelAPIError):
    """Raised before any provider dispatch when an explicit budget is reached."""

    def __init__(self, message: str = "Model request budget reached") -> None:
        super().__init__("deepseek", message)


class BudgetLike(Protocol):
    """Structural view of the aggregate run budget used by the model wrapper."""

    def check_model_request_capacity(self, *, reserve_seconds: float = 0.0) -> None: ...

    def charge_model_request(self, *, reserve_seconds: float = 0.0) -> int: ...

    def remaining(self) -> float: ...

    def elapsed(self) -> float: ...

    def snapshot(self) -> dict[str, Any]: ...


@dataclass
class RunContextInfo:
    """Identity, deadline, cancellation and counters of one request run."""

    run_id: str
    locale: str
    started_at: float = field(default_factory=time.monotonic)
    deadline_at: float | None = None
    cancelled: bool = False
    model_requests: int = 0
    tool_calls: int = 0
    _lock: threading.Lock = field(
        default_factory=threading.Lock, repr=False, compare=False
    )

    def remaining(self) -> float | None:
        if self.deadline_at is None:
            return None
        return max(0.0, self.deadline_at - time.monotonic())

    def expired(self) -> bool:
        remaining = self.remaining()
        return remaining is not None and remaining <= 0.0

    def cancel(self) -> None:
        with self._lock:
            self.cancelled = True

    def charge_request(self) -> int:
        with self._lock:
            self.model_requests += 1
            return self.model_requests

    def charge_tool_call(self) -> int:
        with self._lock:
            self.tool_calls += 1
            return self.tool_calls

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "run_id": self.run_id,
                "locale": self.locale,
                "cancelled": self.cancelled,
                "model_requests": self.model_requests,
                "tool_calls": self.tool_calls,
                "remaining_seconds": (
                    None
                    if self.remaining() is None
                    else round(self.remaining() or 0.0, 2)
                ),
            }


@dataclass
class ModelCallDiagnostics:
    """Per-attempt diagnostics attached to every provider request.

    Specialist counters (`request_seq`, `tool_calls`, `request_limit`,
    `tool_calls_limit`) describe only the current specialist/stage context,
    while `aggregate_*` fields describe the whole request budget, so the two are
    never mixed in logs or telemetry.
    """

    run_id: str
    agent: str
    #: Trusted server-derived domain of the request this call belongs to. It
    #: decides whether the reserved administrative provider capacity may be used
    #: and is never derived from client input.
    domain: ExecutionDomain = UXO_DOMAIN
    stage: str = "model_request"
    # Provider attempts of THIS specialist/stage context.
    request_seq: int = 0
    # Tool calls charged by this specialist context (specialist-scoped).
    tool_calls: int = 0
    request_limit: int = 0
    tool_calls_limit: int = 0
    # Whole-request aggregate usage across all agents (from the run budget).
    aggregate_requests_used: int = 0
    aggregate_tool_calls_used: int = 0
    aggregate_request_limit: int = 0
    aggregate_tool_call_limit: int = 0
    results_available: bool = False
    # Time that must still be available after this attempt for the final answer.
    reserve_seconds: float = 0.0
    budget: BudgetLike | None = None

    def sync_from_budget(self) -> None:
        """Refresh the aggregate snapshot from the live whole-request budget."""
        if self.budget is None:
            return
        snapshot = self.budget.snapshot()
        self.aggregate_requests_used = int(snapshot["requests_used"])
        self.aggregate_tool_calls_used = int(snapshot["tool_calls_used"])
        self.aggregate_request_limit = int(snapshot["max_total_requests"])
        self.aggregate_tool_call_limit = int(snapshot["max_total_tool_calls"])


class ModelRequestGate:
    """Process-wide provider-request accounting with one explicit safeguard.

    * temporary live-test budget: armed explicitly for one bounded verification
      phase (never armed by production code);
    * monotonic total attempt counter kept for diagnostics only, never blocking.

    There is no production sliding-window limit; real concurrency is governed
    by the bounded provider-call admission gate in `app.ai.shared.concurrency`.
    """

    _lock: ClassVar[threading.Lock] = threading.Lock()
    _attempted: ClassVar[int] = 0
    _temporary_budget: ClassVar[int | None] = None
    _temporary_used: ClassVar[int] = 0

    @classmethod
    def arm_temporary_budget(cls, cap: int) -> None:
        """Arm a one-phase spending cap; separate from production rate limits."""
        if cap < 1:
            raise ValueError("Temporary model budget must be positive")
        with cls._lock:
            cls._temporary_budget = int(cap)
            cls._temporary_used = 0

    @classmethod
    def clear_temporary_budget(cls) -> None:
        with cls._lock:
            cls._temporary_budget = None
            cls._temporary_used = 0

    @classmethod
    def temporary_used(cls) -> int:
        with cls._lock:
            return cls._temporary_used

    @classmethod
    def consume(cls, *, now: float | None = None) -> int:
        """Count one attempted provider request or raise the budget error.

        `now` is accepted for backwards-compatible test seams; no sliding window
        is enforced. A refusal happens before any provider dispatch.
        """
        with cls._lock:
            if (
                cls._temporary_budget is not None
                and cls._temporary_used >= cls._temporary_budget
            ):
                raise ModelBudgetExceededError(
                    "Temporary live-test model request budget reached"
                )
            cls._attempted += 1
            if cls._temporary_budget is not None:
                cls._temporary_used += 1
            return cls._attempted

    @classmethod
    def attempted(cls) -> int:
        with cls._lock:
            return cls._attempted

    @classmethod
    def reset(cls) -> None:
        """Test seam only; production code never resets the counter."""
        with cls._lock:
            cls._attempted = 0
            cls._temporary_budget = None
            cls._temporary_used = 0


# Diagnostics context of the currently executing model call (per asyncio task).
_MODEL_CALL: contextvars.ContextVar[ModelCallDiagnostics | None] = (
    contextvars.ContextVar("ai_model_call", default=None)
)


def set_model_call_context(
    diagnostics: ModelCallDiagnostics | None,
) -> contextvars.Token[ModelCallDiagnostics | None]:
    return _MODEL_CALL.set(diagnostics)


def current_model_call() -> ModelCallDiagnostics | None:
    return _MODEL_CALL.get()


def current_execution_domain() -> ExecutionDomain:
    """Domain of the model call in progress; storefront by default."""
    diagnostics = _MODEL_CALL.get()
    return diagnostics.domain if diagnostics is not None else UXO_DOMAIN


def reset_model_call_context(
    token: contextvars.Token[ModelCallDiagnostics | None],
) -> None:
    _MODEL_CALL.reset(token)


__all__ = [
    "BudgetLike",
    "ModelBudgetExceededError",
    "ModelCallDiagnostics",
    "ModelRequestGate",
    "RunContextInfo",
    "current_execution_domain",
    "current_model_call",
    "reset_model_call_context",
    "set_model_call_context",
]
