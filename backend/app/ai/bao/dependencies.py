"""Request-scoped dependencies handed to BAO agents via `RunContext`.

`BAODeps` never carries a live SQLAlchemy session: a streamed run outlives the
FastAPI request that created it, and specialist tools may run concurrently. Each
tool invocation opens and closes its own short-lived session from the approved
application session factory.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.ai.bao.authorization import AdminIdentity
from app.ai.bao.schemas import BaoChatContext
from app.ai.shared.run_context import RunContextInfo

SessionFactory = Callable[[], Session]


def default_session_factory() -> Session:
    """Create a new session from the existing approved application factory."""
    from app.db.session import SessionLocal

    return SessionLocal()


def get_bao_session_factory() -> SessionFactory:
    """FastAPI dependency seam so isolated tests can override the factory."""
    return default_session_factory


class DelegationRejected(RuntimeError):
    """A specialist cannot be invoked again (or at all) in this run."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class BAOBudget:
    """Bounded execution budget of one administrator request."""

    timeout_seconds: float = 90.0
    max_total_requests: int = 40
    max_total_tool_calls: int = 80
    max_delegations: int = 3
    started_at: float = field(default_factory=time.monotonic)
    requests_used: int = 0
    tool_calls_used: int = 0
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
        with self._lock:
            if self.remaining() <= 0.0:
                raise DelegationRejected(
                    "deadline_exceeded", "Run time budget exceeded"
                )
            state = self.delegations.get(target)
            if state == "failed":
                raise DelegationRejected(
                    "already_failed",
                    f"The {target} specialist already failed in this run",
                )
            if state in ("running", "succeeded"):
                raise DelegationRejected(
                    "already_attempted", f"The {target} specialist was already invoked"
                )
            if len(self.delegations) >= self.max_delegations:
                raise DelegationRejected(
                    "budget_exceeded", "Specialist delegation budget exceeded"
                )
            self.delegations[target] = "running"

    def complete_delegation(self, target: str, *, success: bool) -> None:
        with self._lock:
            if self.delegations.get(target) == "running":
                self.delegations[target] = "succeeded" if success else "failed"

    def charge_tool_call(self) -> int:
        with self._lock:
            if self.tool_calls_used >= self.max_total_tool_calls:
                raise RuntimeError(
                    "Aggregate tool call budget for this request reached"
                )
            self.tool_calls_used += 1
            return self.tool_calls_used

    def charge_model_request(self) -> int:
        with self._lock:
            if self.remaining() <= 0.0:
                raise RuntimeError("Run deadline exceeded")
            if self.requests_used >= self.max_total_requests:
                raise RuntimeError(
                    "Aggregate model request budget for this request reached"
                )
            self.requests_used += 1
            return self.requests_used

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


@dataclass
class BAODeps:
    """Server-verified administrative request context. Never serialized into a prompt."""

    admin: AdminIdentity
    locale: str
    run_id: str
    thread_id: str
    context: BaoChatContext = field(default_factory=BaoChatContext)
    budget: BAOBudget = field(default_factory=BAOBudget)
    session_factory: SessionFactory = default_session_factory
    run_context: RunContextInfo | None = None
    # Request-scoped verified tool results keyed by (agent, key). Used so an
    # identical read with identical normalized parameters is not executed twice
    # in one run, and so the orchestrator can reuse a specialist's verified result.
    results: dict[tuple[str, str], Any] = field(default_factory=dict)
    # Attachment ids validated for THIS run that must be released when it ends.
    owned_attachments: list[str] = field(default_factory=list)
    tool_calls: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.run_context is None:
            self.run_context = RunContextInfo(run_id=self.run_id, locale=self.locale)

    @property
    def owner_scope(self) -> str:
        return self.admin.owner_scope

    @contextmanager
    def db_session(self) -> Iterator[Session]:
        """Short-lived session owned by exactly one tool invocation."""
        session = self.session_factory()
        try:
            yield session
        except Exception:
            with suppress(Exception):
                session.rollback()
            raise
        finally:
            session.close()

    def remember(self, agent: str, key: str, value: Any) -> None:
        self.results[(agent, key)] = value

    def recall(self, agent: str, key: str) -> Any | None:
        return self.results.get((agent, key))

    def note_tool_call(self, name: str) -> None:
        self.tool_calls.append(name)
        self.budget.charge_tool_call()

    def track_attachment(self, attachment_id: str) -> None:
        if attachment_id not in self.owned_attachments:
            self.owned_attachments.append(attachment_id)

    def release_attachments(self) -> None:
        """Release every attachment that was validated for this run (idempotent)."""
        from app.ai.bao.attachments import attachment_store

        for attachment_id in list(self.owned_attachments):
            attachment_store.release(attachment_id, self.owner_scope)
        self.owned_attachments.clear()


__all__ = [
    "BAOBudget",
    "BAODeps",
    "DelegationRejected",
    "SessionFactory",
    "default_session_factory",
    "get_bao_session_factory",
]
