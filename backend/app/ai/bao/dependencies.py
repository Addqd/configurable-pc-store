"""Request-scoped dependencies handed to BAO agents via `RunContext`.

`BAODeps` never carries a live SQLAlchemy session: a streamed run outlives the
FastAPI request that created it, and specialist tools may run concurrently. Each
tool invocation opens and closes its own short-lived session from the approved
application session factory.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.ai.bao.authorization import AdminIdentity
from app.ai.bao.schemas import BaoChatContext
from app.ai.shared.budget import RunBudgetBase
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
class BAOBudget(RunBudgetBase):
    """Bounded execution budget of one administrator request.

    Shares the aggregate accounting contract of `app.ai.shared.budget` so the
    shared model wrapper (`app.ai.shared.model.CountingModel`) charges every real
    provider attempt with the same deadline, reserved-time and request-ceiling
    semantics as the storefront domain.
    """

    timeout_seconds: float = 90.0
    max_total_requests: int = 40
    max_total_tool_calls: int = 80
    max_delegations: int = 3

    def reserve_delegation(self, target: str) -> None:
        self._reserve_slot(target, DelegationRejected)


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
    _attachment_lock: threading.Lock = field(
        default_factory=threading.Lock, init=False, repr=False, compare=False
    )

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

    def remember_navigation(self, result: Any) -> None:
        """Keep every verified navigation action of this run, in creation order.

        Navigation is an orchestrator tool (not a specialist delegation), so its
        results must be delivered separately from the specialist activity rows.
        """
        existing = self.results.get(("orchestrator", "navigation"))
        items = list(existing) if isinstance(existing, list) else []
        items.append(result)
        self.results[("orchestrator", "navigation")] = items

    def navigation_results(self) -> list[Any]:
        existing = self.results.get(("orchestrator", "navigation"))
        return list(existing) if isinstance(existing, list) else []

    def recall(self, agent: str, key: str) -> Any | None:
        return self.results.get((agent, key))

    def note_tool_call(self, name: str) -> None:
        self.tool_calls.append(name)
        self.budget.charge_tool_call()

    def track_attachment(self, attachment_id: str) -> None:
        with self._attachment_lock:
            if attachment_id not in self.owned_attachments:
                self.owned_attachments.append(attachment_id)

    def transfer_attachment_ownership(
        self,
        attachment_ids: Sequence[str],
        *,
        proposal_id: str,
        proposal_expires_at: float,
    ) -> tuple[list[str], list[str]]:
        """Move publication attachments from this request to a registered proposal.

        Called only after the proposal was successfully registered. Claimed ids
        leave request-owned cleanup responsibility; rejected ids stay request-owned
        so normal request cleanup still releases the files.
        """
        from app.ai.bao.attachments import attachment_store

        claimed, rejected = attachment_store.claim_for_proposal(
            list(attachment_ids),
            self.owner_scope,
            proposal_id=proposal_id,
            expires_at=proposal_expires_at,
        )
        if claimed:
            claimed_set = set(claimed)
            with self._attachment_lock:
                self.owned_attachments = [
                    item for item in self.owned_attachments if item not in claimed_set
                ]
        return claimed, rejected

    def release_attachment(self, attachment_id: str | None) -> bool:
        """Release one request-owned attachment immediately (search lifecycle)."""
        if not attachment_id:
            return False
        from app.ai.bao.attachments import attachment_store

        with self._attachment_lock:
            self.owned_attachments = [
                item for item in self.owned_attachments if item != attachment_id
            ]
        return attachment_store.release_unowned(attachment_id, self.owner_scope)

    def release_search_attachments(self) -> int:
        """Release only request-owned search photographs, never publication files."""
        from app.ai.bao.attachments import attachment_store

        search_ids: list[str] = []
        with self._attachment_lock:
            remaining: list[str] = []
            for attachment_id in self.owned_attachments:
                item = attachment_store.get(attachment_id, self.owner_scope)
                if item is not None and item.purpose == "search":
                    search_ids.append(attachment_id)
                else:
                    remaining.append(attachment_id)
            self.owned_attachments = remaining
        released = 0
        for attachment_id in search_ids:
            if attachment_store.release_unowned(attachment_id, self.owner_scope):
                released += 1
        return released

    def release_attachments(self) -> None:
        """Release every request-owned attachment (idempotent, proposal-safe)."""
        from app.ai.bao.attachments import attachment_store

        with self._attachment_lock:
            owned = list(self.owned_attachments)
            self.owned_attachments.clear()
        for attachment_id in owned:
            attachment_store.release_unowned(attachment_id, self.owner_scope)


__all__ = [
    "BAOBudget",
    "BAODeps",
    "DelegationRejected",
    "SessionFactory",
    "default_session_factory",
    "get_bao_session_factory",
]
