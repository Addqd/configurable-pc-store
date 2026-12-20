"""Cost, rate, time, ownership and text guards for the UXO agents.

The model is never trusted to stay within budgets: every run carries an explicit
`RunBudget`, every real model request goes through `ModelRequestGate`, and the
HTTP layer applies per-identity rate limits. Checks fail closed.

Production model limits are a sliding window (they recover with time). A
temporary live-test spending limit is a separate, explicitly armed counter and is
never enabled by default, so a smoke-test budget can never become a permanent
production outage.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import ClassVar

from pydantic_ai.exceptions import ModelAPIError

from app.services.errors import ServiceError


class RateLimitExceededError(ServiceError):
    status_code = 429


class ModelBudgetExceededError(ModelAPIError):
    """Raised before any HTTP call when an explicit temporary budget is exhausted."""

    def __init__(self, message: str = "Model request budget reached") -> None:
        super().__init__("deepseek", message)


class ModelRateLimitExceededError(ModelAPIError):
    """Raised when the production sliding-window provider request limit is hit."""

    def __init__(self, message: str = "Model request rate limit reached") -> None:
        super().__init__("deepseek", message)


class DelegationBudgetExceeded(RuntimeError):
    """Raised when a run tries to delegate beyond its specialist budget."""


class DelegationRejected(DelegationBudgetExceeded):
    """A delegation was rejected before any specialist was invoked.

    `code` distinguishes a real budget/deadline refusal from a duplicate attempt
    after a specialist already ran (or already failed) in this run.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class ModelRequestGate:
    """Process-wide provider-request gate with two separate safeguards.

    * production: a sliding-window rate limit that recovers automatically;
    * temporary live-test budget: armed explicitly for one bounded verification
      phase (never armed by production code).

    The monotonic total counter is kept for diagnostics only and never blocks
    requests by itself.
    """

    _lock: ClassVar[threading.Lock] = threading.Lock()
    _attempted: ClassVar[int] = 0
    _window: ClassVar[deque[float]] = deque()
    _window_limit: ClassVar[int] = 120
    _window_seconds: ClassVar[float] = 60.0
    _temporary_budget: ClassVar[int | None] = None
    _temporary_used: ClassVar[int] = 0

    @classmethod
    def configure_production(cls, limit: int, window_seconds: float) -> None:
        with cls._lock:
            cls._window_limit = max(1, int(limit))
            cls._window_seconds = max(0.001, float(window_seconds))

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
        """Count one attempted provider request or raise a typed budget/rate error.

        `now` is injectable for deterministic unit tests; production calls use
        `time.monotonic()`.
        """
        timestamp = time.monotonic() if now is None else now
        with cls._lock:
            boundary = timestamp - cls._window_seconds
            while cls._window and cls._window[0] <= boundary:
                cls._window.popleft()
            if (
                cls._temporary_budget is not None
                and cls._temporary_used >= cls._temporary_budget
            ):
                raise ModelBudgetExceededError(
                    "Temporary live-test model request budget reached"
                )
            if len(cls._window) >= cls._window_limit:
                raise ModelRateLimitExceededError()
            cls._attempted += 1
            cls._window.append(timestamp)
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
            cls._window.clear()
            cls._temporary_budget = None
            cls._temporary_used = 0
            cls._window_limit = 120
            cls._window_seconds = 60.0


@dataclass
class RunBudget:
    """Bounded delegation, wall-clock budget and per-specialist state of one run."""

    max_delegations: int = 4
    timeout_seconds: float = 60.0
    started_at: float = field(default_factory=time.monotonic)
    # target -> "running" | "succeeded" | "failed"
    delegations: dict[str, str] = field(default_factory=dict)
    _lock: threading.Lock = field(
        default_factory=threading.Lock, repr=False, compare=False
    )

    def elapsed(self) -> float:
        return time.monotonic() - self.started_at

    def remaining(self) -> float:
        return max(0.0, self.timeout_seconds - self.elapsed())

    def expired(self) -> bool:
        return self.remaining() <= 0.0

    def reserve_delegation(self, target: str) -> None:
        """Reserve one real specialist invocation or raise `DelegationRejected`."""
        with self._lock:
            if self.remaining() <= 0.0:
                raise DelegationRejected(
                    "deadline_exceeded", "Run time budget exceeded before delegation"
                )
            state = self.delegations.get(target)
            if state == "failed":
                raise DelegationRejected(
                    "already_failed",
                    f"The {target} specialist already failed in this run; not retrying",
                )
            if state in ("running", "succeeded"):
                raise DelegationRejected(
                    "already_attempted",
                    f"The {target} specialist was already invoked in this run",
                )
            if len(self.delegations) >= self.max_delegations:
                raise DelegationRejected(
                    "budget_exceeded", "Specialist delegation budget exceeded"
                )
            self.delegations[target] = "running"

    def complete_delegation(self, target: str, *, success: bool) -> None:
        with self._lock:
            if target in self.delegations and self.delegations[target] == "running":
                self.delegations[target] = "succeeded" if success else "failed"

    def state_of(self, target: str) -> str | None:
        with self._lock:
            return self.delegations.get(target)

    # Backwards-compatible helper used by internal callers; reserves the slot.
    def consume_delegation(self, target: str) -> None:
        self.reserve_delegation(target)


class SlidingWindowRateLimiter:
    """In-process sliding-window limiter keyed by authenticated id or guest fingerprint."""

    def __init__(self, window_seconds: float = 60.0) -> None:
        self._window = window_seconds
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str, limit: int) -> None:
        now = time.monotonic()
        with self._lock:
            bucket = self._hits.setdefault(key, deque())
            boundary = now - self._window
            while bucket and bucket[0] <= boundary:
                bucket.popleft()
            if len(bucket) >= limit:
                raise RateLimitExceededError("Too many AI requests; try again later")
            bucket.append(now)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()


chat_rate_limiter = SlidingWindowRateLimiter()

MAX_TEXT_CHARS = 8000


def clean_text(value: str | None, limit: int = MAX_TEXT_CHARS) -> str:
    """Remove control characters and bound length of untrusted text."""
    if not value:
        return ""
    cleaned = "".join(ch for ch in value if ch in "\n\t " or ord(ch) >= 32)
    return cleaned.strip()[:limit]


def bounded_history[T](history: list[T], limit: int) -> list[T]:
    """Keep the most recent `limit` entries of a conversation."""
    if limit < 1:
        return []
    return history[-limit:]


def require_authenticated(user: object | None) -> Callable[[], None]:
    if user is None:

        def _deny() -> None:
            raise PermissionError("Authentication required")

        return _deny
    return lambda: None
