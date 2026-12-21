"""Cost, rate, time, ownership and text guards for the UXO agents.

The model is never trusted to stay within budgets: every run carries an explicit
`RunBudget`, every real model request goes through `ModelRequestGate`, and the
HTTP layer applies per-identity rate limits. Checks fail closed.

The historical global production sliding-window provider limit
(`ai_model_requests_per_window` / `ai_model_window_seconds`) was removed: it
failed legitimate bursts above 120 calls per minute unrelated to real provider
capacity. Concurrency is now governed by `app.ai.concurrency` (bounded active
runs and bounded concurrent provider calls). A temporary live-test spending
limit remains a separate, explicitly armed counter and is never enabled by
default.
"""

from __future__ import annotations

import contextvars
import json
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, ClassVar

from pydantic_ai import UsageLimits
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


class AggregateBudgetExceededError(ModelAPIError):
    """Whole-request execution budget (all agents combined) is exhausted."""

    def __init__(self, message: str = "Aggregate run budget exceeded") -> None:
        super().__init__("deepseek", message)


class RunDeadlineExceeded(ModelAPIError):
    """The whole-request deadline passed before the next provider request."""

    def __init__(self, message: str = "Run deadline exceeded") -> None:
        super().__init__("deepseek", message)


class DuplicateToolCallError(RuntimeError):
    """An identical tool call (same normalized arguments) was already executed."""

    def __init__(self, tool_name: str, repeats: int) -> None:
        super().__init__(
            f"Tool {tool_name} was already called with the same arguments "
            f"({repeats} times); not repeating an ineffective call"
        )
        self.tool_name = tool_name
        self.repeats = repeats


@dataclass(frozen=True)
class AgentLimits:
    """Independently configurable bounded policy of one agent."""

    agent: str
    request_limit: int
    tool_calls_limit: int

    def usage_limits(self) -> UsageLimits:
        return UsageLimits(
            request_limit=max(1, self.request_limit),
            tool_calls_limit=max(1, self.tool_calls_limit),
        )


@dataclass
class ModelCallDiagnostics:
    """Per-request, per-agent diagnostics attached to every provider attempt.

    Specialist counters (`request_seq`, `tool_calls`, `request_limit`,
    `tool_calls_limit`) describe only the current specialist/stage context,
    while `aggregate_*` fields describe the whole customer request budget, so
    the two are never mixed in logs or telemetry.
    """

    run_id: str
    agent: str
    stage: str = "model_request"
    # Provider attempts of THIS specialist/stage context.
    request_seq: int = 0
    # Tool calls charged by this specialist context (specialist-scoped).
    tool_calls: int = 0
    request_limit: int = 0
    tool_calls_limit: int = 0
    # Whole-request aggregate usage across all agents (from RunBudget).
    aggregate_requests_used: int = 0
    aggregate_tool_calls_used: int = 0
    aggregate_request_limit: int = 0
    aggregate_tool_call_limit: int = 0
    results_available: bool = False
    # Time that must still be available after this attempt for the final answer.
    reserve_seconds: float = 0.0
    budget: RunBudget | None = None

    def sync_from_budget(self) -> None:
        """Refresh the aggregate snapshot from the live whole-request budget."""
        if self.budget is None:
            return
        snapshot = self.budget.snapshot()
        self.aggregate_requests_used = int(snapshot["requests_used"])
        self.aggregate_tool_calls_used = int(snapshot["tool_calls_used"])
        self.aggregate_request_limit = int(snapshot["max_total_requests"])
        self.aggregate_tool_call_limit = int(snapshot["max_total_tool_calls"])


class DelegationRejected(DelegationBudgetExceeded):
    """A delegation was rejected before any specialist was invoked.

    `code` distinguishes a real budget/deadline refusal from a duplicate attempt
    after a specialist already ran (or already failed) in this run.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class ModelRequestGate:
    """Process-wide provider-request accounting with one explicit safeguard.

    * temporary live-test budget: armed explicitly for one bounded verification
      phase (never armed by production code);
    * monotonic total attempt counter kept for diagnostics only, never blocking.

    There is no production sliding-window limit; real concurrency is governed
    by the bounded provider-call admission gate in `app.ai.concurrency`.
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
        """Count one attempted provider request or raise the temporary budget error.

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


@dataclass
class RunBudget:
    """Bounded delegation, wall-clock, aggregate and per-specialist state of one run."""

    max_delegations: int = 4
    timeout_seconds: float = 60.0
    started_at: float = field(default_factory=time.monotonic)
    # Aggregate ceiling for the whole customer request (all agents combined).
    max_total_requests: int = 60
    max_total_tool_calls: int = 90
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
        """Non-mutating check so a refusal never charges for an undispatched attempt."""
        with self._lock:
            if self.remaining() <= reserve_seconds:
                raise RunDeadlineExceeded()
            if self.requests_used >= self.max_total_requests:
                raise AggregateBudgetExceededError(
                    "Aggregate model request budget for this request reached"
                )

    def charge_model_request(self, *, reserve_seconds: float = 0.0) -> int:
        """Count one provider attempt of any agent or raise a typed budget error."""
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


class DuplicateToolCallGuard:
    """Detects repeated identical tool calls with equivalent normalized arguments.

    Request-scoped and thread-safe. The first call is always allowed; repeating
    the exact same normalized arguments raises `DuplicateToolCallError` instead of
    burning model/tool budget on a call that cannot produce new information.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seen: dict[tuple[str, str], int] = {}

    @staticmethod
    def _normalize(args: dict[str, Any] | None) -> str:
        payload = args or {}
        return json.dumps(payload, sort_keys=True, default=str, separators=(",", ":"))

    def check(self, tool_name: str, args: dict[str, Any] | None = None) -> None:
        key = (tool_name, self._normalize(args))
        with self._lock:
            count = self._seen.get(key, 0) + 1
            self._seen[key] = count
        if count > 1:
            raise DuplicateToolCallError(tool_name, count)

    def count(self, tool_name: str, args: dict[str, Any] | None = None) -> int:
        with self._lock:
            return self._seen.get((tool_name, self._normalize(args)), 0)


@dataclass(frozen=True)
class StoredCatalogSet:
    """Purpose-aware record of one completed bounded catalog retrieval.

    Repeated unrelated searches never overwrite the verified reference set:
    generic searches are stored under `catalog_search_results`, while the
    reference set of the current task (draft / proposal / offered / explicit /
    saved / visual) is stored under `catalog_products` + this record.
    """

    purpose: str
    source: str
    product_ids: tuple[int, ...]
    products: tuple[Any, ...]
    complete: bool
    missing_ids: tuple[int, ...]
    status: str  # "success" | "partial" | "empty"
    task: str = ""


class RunResultStore:
    """Request-scoped storage for validated specialist results.

    A complete backend result (proposal, changeset, compatibility report, catalog
    result, value assessment) survives a later model formatting failure, usage
    limit or recoverable timeout. Records are bound to one `run_id` and one
    `owner_scope`, so results of another request or another account can never be
    recovered. Process-global mutable state is never used.
    """

    _ALLOWED_KEYS: ClassVar[frozenset[str]] = frozenset(
        {
            "build_proposal",
            "build_changeset",
            "build_review",
            "compatibility",
            "snapshot",
            "catalog_products",
            "catalog_reference",
            "catalog_search_results",
            "catalog_search_record",
            "catalog_visual_results",
            "catalog_visual_result",
            "value_comparison",
            "budget_assessment",
            "price_snapshot",
            # Verified non-actionable outcomes and owner-scoped build lists must
            # survive a later formatting failure like any other validated result.
            "unchanged_message",
            "saved_builds",
        }
    )

    def __init__(self, *, run_id: str, owner_scope: str) -> None:
        self._run_id = run_id
        self._owner_scope = owner_scope
        self._lock = threading.Lock()
        self._records: dict[tuple[str, str], Any] = {}
        self._discarded = False

    def put(self, agent: str, key: str, value: Any) -> None:
        if key not in self._ALLOWED_KEYS or value is None:
            return
        with self._lock:
            if self._discarded:
                return
            self._records[(agent, key)] = value

    def get(self, agent: str, key: str) -> Any | None:
        with self._lock:
            if self._discarded:
                return None
            return self._records.get((agent, key))

    def put_catalog_reference(self, record: StoredCatalogSet) -> None:
        """Store the verified reference set of the current task purposefully."""
        self.put("catalog", "catalog_products", list(record.products))
        self.put("catalog", "catalog_reference", record)

    def put_catalog_search(
        self,
        products: list[Any],
        *,
        query: str | None = None,
        task: str = "",
        complete: bool = True,
    ) -> None:
        """Record one ordinary catalog search under its own purpose record.

        Generic searches never overwrite the verified reference set and never
        merge with it; recovery reads only this purpose record for a failed
        ordinary search. The record is bound to this run and owner scope.
        """
        items = list(products)
        ids = tuple(
            pid
            for pid in (getattr(item, "product_id", None) for item in items)
            if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
        )
        self.put("catalog", "catalog_search_results", items)
        self.put(
            "catalog",
            "catalog_search_record",
            StoredCatalogSet(
                purpose="ordinary_search",
                source="search",
                product_ids=ids,
                products=tuple(items),
                complete=complete,
                missing_ids=(),
                status="success" if items else "empty",
                task=(query or task or "")[:200],
            ),
        )

    def catalog_search(self) -> StoredCatalogSet | None:
        """Purpose-aware record of the last ordinary catalog search."""
        value = self.get("catalog", "catalog_search_record")
        return value if isinstance(value, StoredCatalogSet) else None

    def catalog_reference(self) -> StoredCatalogSet | None:
        value = self.get("catalog", "catalog_reference")
        return value if isinstance(value, StoredCatalogSet) else None

    def agent_keys(self, agent: str) -> dict[str, Any]:
        with self._lock:
            if self._discarded:
                return {}
            return {
                key: value
                for (owner, key), value in self._records.items()
                if owner == agent
            }

    def has_results(self, agent: str) -> bool:
        return bool(self.agent_keys(agent))

    def discard_all(self) -> None:
        """Cancellation / staleness: never recover cancelled or stale results."""
        with self._lock:
            self._discarded = True
            self._records.clear()

    @property
    def run_id(self) -> str:
        return self._run_id

    @property
    def owner_scope(self) -> str:
        return self._owner_scope


# Diagnostics context of the currently executing model call (per asyncio task).
_MODEL_CALL: contextvars.ContextVar[ModelCallDiagnostics | None] = (
    contextvars.ContextVar("uxo_model_call", default=None)
)


def set_model_call_context(
    diagnostics: ModelCallDiagnostics | None,
) -> contextvars.Token[ModelCallDiagnostics | None]:
    return _MODEL_CALL.set(diagnostics)


def current_model_call() -> ModelCallDiagnostics | None:
    return _MODEL_CALL.get()


def reset_model_call_context(
    token: contextvars.Token[ModelCallDiagnostics | None],
) -> None:
    _MODEL_CALL.reset(token)


class SlidingWindowRateLimiter:
    """In-process sliding-window limiter keyed by authenticated id or guest fingerprint.

    Expired entries are reclaimed automatically on every check (empty buckets are
    dropped and stale buckets are pruned) so long-lived processes keep bounded
    memory without a background task.
    """

    MAX_TRACKED_KEYS = 4096

    def __init__(self, window_seconds: float = 60.0) -> None:
        self._window = window_seconds
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _prune(self, now: float) -> None:
        boundary = now - self._window
        stale = []
        for key, bucket in self._hits.items():
            while bucket and bucket[0] <= boundary:
                bucket.popleft()
            if not bucket:
                stale.append(key)
        for key in stale:
            self._hits.pop(key, None)
        # Hard bound: drop the oldest-inserted keys if the map still grew.
        overflow = len(self._hits) - self.MAX_TRACKED_KEYS
        if overflow > 0:
            for key in list(self._hits.keys())[:overflow]:
                self._hits.pop(key, None)

    def check(self, key: str, limit: int) -> None:
        now = time.monotonic()
        with self._lock:
            # Cleanup runs on every request so expired entries never accumulate.
            self._prune(now)
            bucket = self._hits.get(key)
            if bucket is None:
                bucket = deque()
                self._hits[key] = bucket
            if len(bucket) >= limit:
                raise RateLimitExceededError("Too many AI requests; try again later")
            bucket.append(now)

    def prune(self) -> None:
        with self._lock:
            self._prune(time.monotonic())

    def tracked_keys(self) -> int:
        with self._lock:
            self._prune(time.monotonic())
            return len(self._hits)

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
