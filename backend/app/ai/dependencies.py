"""Request-scoped dependencies handed to PydanticAI agents via `RunContext`."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.ai.guards import RunBudget
from app.ai.schemas import BuildDraftInput, BuildSnapshot, ChatRequestContext
from app.models import User


@dataclass
class UXODeps:
    """Server-verified request context. Never serialized into a model prompt."""

    db: Session
    user: User | None
    locale: str
    thread_id: str
    run_id: str
    request_context: ChatRequestContext
    draft_input: BuildDraftInput | None = None
    draft_snapshot: BuildSnapshot | None = None
    previous_snapshot: BuildSnapshot | None = None
    budget: RunBudget = field(default_factory=RunBudget)
    request_audit: dict[str, Any] = field(default_factory=dict)

    @property
    def account_id(self) -> int | None:
        return self.user.id if self.user is not None else None

    @property
    def owner_scope(self) -> str:
        return f"user:{self.user.id}" if self.user is not None else "guest"

    @property
    def is_authenticated(self) -> bool:
        return self.user is not None
