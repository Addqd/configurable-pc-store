"""Request-scoped dependencies handed to PydanticAI agents via `RunContext`.

`UXODeps` deliberately carries **no** live SQLAlchemy `Session`. Streamed agent
execution outlives the FastAPI endpoint that created the request context, and
synchronous specialist tools may execute concurrently; each tool invocation opens
its own short-lived session from the process-wide `sessionmaker` and closes it in
a `finally` block.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.ai.shared.image_input import RequestImage
from app.ai.uxo.guards import DuplicateToolCallGuard, RunBudget, RunResultStore
from app.ai.uxo.schemas import BuildDraftInput, BuildSnapshot, ChatRequestContext

SessionFactory = Callable[[], Session]


def default_session_factory() -> Session:
    """Create a new session from the existing approved application factory."""
    from app.db.session import SessionLocal

    return SessionLocal()


def get_ai_session_factory() -> SessionFactory:
    """FastAPI dependency seam so isolated tests can override the factory."""
    return default_session_factory


@dataclass(frozen=True)
class UserIdentity:
    """Minimal verified identity kept after the auth request session closes."""

    id: int
    role: str = "user"


@dataclass
class ScopedDeps:
    """One tool invocation's dependency view with its own live session."""

    parent: UXODeps
    db: Session

    def __getattr__(self, name: str) -> Any:
        return getattr(self.parent, name)

    @property
    def user(self) -> UserIdentity | None:
        return self.parent.user

    @property
    def user_id(self) -> int | None:
        return self.parent.user_id

    @property
    def is_authenticated(self) -> bool:
        return self.parent.is_authenticated

    @property
    def owner_scope(self) -> str:
        return self.parent.owner_scope


@dataclass
class UXODeps:
    """Server-verified request context. Never serialized into a model prompt."""

    user: UserIdentity | None
    locale: str
    thread_id: str
    run_id: str
    request_context: ChatRequestContext
    draft_input: BuildDraftInput | None = None
    draft_snapshot: BuildSnapshot | None = None
    previous_snapshot: BuildSnapshot | None = None
    # Expected post-application draft the previous snapshot belongs to; a
    # rollback is valid only while the current draft still equals this state.
    previous_post_snapshot: BuildSnapshot | None = None
    budget: RunBudget = field(default_factory=RunBudget)
    session_factory: SessionFactory = default_session_factory
    request_audit: dict[str, Any] = field(default_factory=dict)
    # Request-scoped validated results and duplicate-tool-call detection. Both are
    # owned by exactly one run and one authorized identity.
    results: RunResultStore | None = None
    # Request-scoped validated photograph for native visual product search. Only
    # ever holds the normalized buffer of THIS request; never serialized, never
    # logged, cleared on success/failure/timeout/cancellation/disconnect.
    image: RequestImage | None = None
    tool_guard: DuplicateToolCallGuard = field(default_factory=DuplicateToolCallGuard)
    # Verified owner scope of the HTTP request (`guest:<token>` or `user:<id>`).
    # Must match the scope used to register and re-validate proposals; an
    # explicit value from the request wins over the identity fallback.
    owner_scope: str = ""

    def release_image(self) -> None:
        """Drop the application-owned image buffer reference (idempotent)."""
        image = self.image
        if image is not None:
            image.clear()
            self.image = None

    def __post_init__(self) -> None:
        if not self.owner_scope:
            self.owner_scope = (
                f"user:{self.user.id}" if self.user is not None else "guest"
            )
        if self.results is None:
            self.results = RunResultStore(
                run_id=self.run_id, owner_scope=self.owner_scope
            )

    def store_result(self, agent: str, key: str, value: Any) -> None:
        if self.results is not None:
            self.results.put(agent, key, value)

    def stored_results(self, agent: str) -> dict[str, Any]:
        if self.results is None:
            return {}
        return self.results.agent_keys(agent)

    @property
    def user_id(self) -> int | None:
        return self.user.id if self.user is not None else None

    @property
    def account_id(self) -> int | None:
        return self.user_id

    @property
    def is_authenticated(self) -> bool:
        return self.user is not None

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

    @contextmanager
    def session_deps(self) -> Iterator[ScopedDeps]:
        with self.db_session() as session:
            yield ScopedDeps(parent=self, db=session)
