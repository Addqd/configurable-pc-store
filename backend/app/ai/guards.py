"""Cost, rate, time, ownership and text guards for the UXO agents.

The model is never trusted to stay within budgets: every run carries an explicit
`RunBudget`, every real model request goes through `ModelRequestGate`, and the
HTTP layer applies per-identity rate limits. Checks fail closed.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

from pydantic_ai.exceptions import ModelAPIError

from app.services.errors import ServiceError


class RateLimitExceededError(ServiceError):
    status_code = 429


class ModelBudgetExceededError(ModelAPIError):
    """Raised before any HTTP call when the process-wide model request cap is hit."""

    def __init__(self, message: str = "Model request cap reached") -> None:
        super().__init__("deepseek", message)


class DelegationBudgetExceeded(RuntimeError):
    """Raised when a run tries to delegate beyond its specialist budget."""


class ModelRequestGate:
    """Process-wide counter of real provider requests (never used by tests)."""

    _lock = threading.Lock()
    _attempted = 0
    _cap = 100

    @classmethod
    def configure(cls, cap: int) -> None:
        with cls._lock:
            cls._cap = max(1, cap)

    @classmethod
    def consume(cls) -> int:
        """Count one attempted provider request or raise once the cap is reached."""
        with cls._lock:
            if cls._attempted >= cls._cap:
                raise ModelBudgetExceededError()
            cls._attempted += 1
            return cls._attempted

    @classmethod
    def attempted(cls) -> int:
        with cls._lock:
            return cls._attempted

    @classmethod
    def reset(cls) -> None:
        """Test/administration seam; never called by request handling."""
        with cls._lock:
            cls._attempted = 0


@dataclass
class RunBudget:
    """Bounded delegation and wall-clock budget of one chat run."""

    max_delegations: int = 4
    timeout_seconds: float = 60.0
    started_at: float = field(default_factory=time.monotonic)
    delegations: list[str] = field(default_factory=list)

    def elapsed(self) -> float:
        return time.monotonic() - self.started_at

    def expired(self) -> bool:
        return self.elapsed() >= self.timeout_seconds

    def consume_delegation(self, target: str) -> None:
        if self.expired():
            raise DelegationBudgetExceeded("Run time budget exceeded")
        if len(self.delegations) >= self.max_delegations:
            raise DelegationBudgetExceeded("Specialist delegation budget exceeded")
        if target in self.delegations:
            raise DelegationBudgetExceeded(f"Delegation loop detected for {target}")
        self.delegations.append(target)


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
