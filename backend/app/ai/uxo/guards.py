"""Cost, rate, time, ownership and text guards for the UXO agents.

The model is never trusted to stay within budgets: every run carries an explicit
`RunBudget`, every real model request goes through `ModelRequestGate`, and the
HTTP layer applies per-identity rate limits. Checks fail closed.

The historical global production sliding-window provider limit
(`ai_model_requests_per_window` / `ai_model_window_seconds`) was removed: it
failed legitimate bursts above 120 calls per minute unrelated to real provider
capacity. Concurrency is now governed by `app.ai.shared.concurrency` (bounded active
runs and bounded concurrent provider calls). A temporary live-test spending
limit remains a separate, explicitly armed counter and is never enabled by
default.
"""

from __future__ import annotations

import json
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, ClassVar

from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import ModelAPIError

from app.ai.shared.budget import (
    AggregateBudgetExceededError,
    RunBudgetBase,
    RunDeadlineExceeded,
)
from app.ai.shared.run_context import (
    ModelBudgetExceededError,
    ModelCallDiagnostics,
    ModelRequestGate,
    current_model_call,
    reset_model_call_context,
    set_model_call_context,
)
from app.services.errors import ServiceError


class RateLimitExceededError(ServiceError):
    status_code = 429


class ModelRateLimitExceededError(ModelAPIError):
    """Raised when the production sliding-window provider request limit is hit."""

    def __init__(self, message: str = "Model request rate limit reached") -> None:
        super().__init__("deepseek", message)


class DelegationBudgetExceeded(RuntimeError):
    """Raised when a run tries to delegate beyond its specialist budget."""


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


class DelegationRejected(DelegationBudgetExceeded):
    """A delegation was rejected before any specialist was invoked.

    `code` distinguishes a real budget/deadline refusal from a duplicate attempt
    after a specialist already ran (or already failed) in this run.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class RunBudget(RunBudgetBase):
    """Bounded delegation, wall-clock, aggregate and per-specialist state of one run."""

    timeout_seconds: float = 60.0
    # Aggregate ceiling for the whole customer request (all agents combined).
    max_total_requests: int = 60
    max_total_tool_calls: int = 90
    max_delegations: int = 4

    def reserve_delegation(self, target: str) -> None:
        """Reserve one real specialist invocation or raise `DelegationRejected`."""
        self._reserve_slot(target, DelegationRejected)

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


__all__ = [
    "MAX_TEXT_CHARS",
    "AgentLimits",
    "AggregateBudgetExceededError",
    "DelegationBudgetExceeded",
    "DelegationRejected",
    "DuplicateToolCallError",
    "DuplicateToolCallGuard",
    "ModelBudgetExceededError",
    "ModelCallDiagnostics",
    "ModelRateLimitExceededError",
    "ModelRequestGate",
    "RateLimitExceededError",
    "RunBudget",
    "RunDeadlineExceeded",
    "RunResultStore",
    "SlidingWindowRateLimiter",
    "StoredCatalogSet",
    "bounded_history",
    "chat_rate_limiter",
    "clean_text",
    "current_model_call",
    "require_authenticated",
    "reset_model_call_context",
    "set_model_call_context",
]
