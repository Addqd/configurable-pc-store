"""Bounded process-local registry of server-authoritative AI proposals.

The owner explicitly approved temporary in-memory proposal storage: no database,
Redis, migration or persistent AI storage. Every actionable proposal/change set
is registered server-side with an opaque identity bound to the verified owner
(authenticated user or server-issued guest session) and the conversation/draft.

`POST /api/v1/ai/proposals/validate` retrieves the authoritative record by id,
verifies ownership and derives the permitted effects exclusively from the
registered proposal. Client-supplied `operation`, `allowed_slots` and
`removal_allowed` are treated as untrusted claims and ignored.

Records expire after a bounded TTL (default 30 minutes) and the registry has a
bounded size (default 256 entries); expired entries are reclaimed on every
access/registration. A process restart or expiration invalidates a proposal;
the client handles that with a clear localized expiration message and a safe
regeneration path. Complete private conversation histories are never stored.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from app.ai.schemas import AuthorizedOperation
from app.schemas.build import VALID_SLOTS, Slot

DEFAULT_TTL_SECONDS = 1800.0
DEFAULT_MAX_ENTRIES = 256


@dataclass
class RegisteredProposal:
    proposal_id: str
    owner_key: str
    thread_id: str
    conversation_id: str
    draft_id: str | None
    editing_build_id: int | None
    initial_revision: int | None
    baseline_slots: dict[str, int | None]
    operation: AuthorizedOperation
    allowed_slots: tuple[Slot, ...]
    removal_allowed: bool
    target_slots: dict[str, int | None]
    total_price_rub: Decimal | None = None
    budget_max_rub: Decimal | None = None
    previous_slots: dict[str, int | None] | None = None
    expected_post_slots: dict[str, int | None] | None = None
    created_at: float = field(default_factory=time.monotonic)
    expires_at: float = 0.0
    # Lifecycle: issued -> validated -> applied / restored (never skipped).
    status: str = "issued"
    # Token + snapshot of the most recent successful validation. A mutation is
    # accepted as applied only for the exact validated snapshot.
    validation_token: str | None = None
    validated_at: float | None = None
    validated_total_rub: Decimal | None = None
    validated_signature: str | None = None
    applied_revisions: list[int] = field(default_factory=list)
    application_count: int = 0

    def expired(self, now: float) -> bool:
        return now >= self.expires_at

    def allows_slot(self, slot: str) -> bool:
        if self.operation in ("new_build", "rollback"):
            return slot in VALID_SLOTS
        if self.operation == "modify_slots":
            return slot in self.allowed_slots
        return False


def normalize_slots(slots: dict[str, Any] | None) -> dict[str, int | None]:
    result: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    if not slots:
        return result
    for slot in VALID_SLOTS:
        value = slots.get(slot)
        result[slot] = int(value) if isinstance(value, int) and value > 0 else None
    return result


class ProposalRegistry:
    """Thread-safe bounded in-memory proposal store with TTL expiration."""

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
    ) -> None:
        self._ttl = max(1.0, float(ttl_seconds))
        self._max_entries = max(1, int(max_entries))
        self._entries: OrderedDict[str, RegisteredProposal] = OrderedDict()
        self._lock = threading.Lock()
        self.expired_reclaimed = 0
        self.evicted = 0

    def configure(self, ttl_seconds: float, max_entries: int) -> None:
        with self._lock:
            self._ttl = max(1.0, float(ttl_seconds))
            self._max_entries = max(1, int(max_entries))

    def _cleanup_locked(self, now: float) -> None:
        expired_ids = [
            pid for pid, entry in self._entries.items() if entry.expired(now)
        ]
        for pid in expired_ids:
            self._entries.pop(pid, None)
            self.expired_reclaimed += 1

    def register(
        self,
        *,
        owner_key: str,
        thread_id: str,
        draft_id: str | None,
        editing_build_id: int | None,
        initial_revision: int | None,
        baseline_slots: dict[str, int | None],
        operation: AuthorizedOperation,
        allowed_slots: tuple[Slot, ...] | list[Slot],
        removal_allowed: bool,
        target_slots: dict[str, int | None],
        total_price_rub: Decimal | None = None,
        budget_max_rub: Decimal | None = None,
        previous_slots: dict[str, int | None] | None = None,
        expected_post_slots: dict[str, int | None] | None = None,
        proposal_id: str | None = None,
    ) -> RegisteredProposal:
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            while len(self._entries) >= self._max_entries:
                self._entries.popitem(last=False)
                self.evicted += 1
            opaque = proposal_id or f"prp_{secrets.token_urlsafe(24)}"
            while opaque in self._entries:
                opaque = f"prp_{secrets.token_urlsafe(24)}"
            entry = RegisteredProposal(
                proposal_id=opaque,
                owner_key=owner_key,
                thread_id=thread_id,
                conversation_id=f"{owner_key}:{thread_id}",
                draft_id=draft_id,
                editing_build_id=editing_build_id,
                initial_revision=initial_revision,
                baseline_slots=normalize_slots(baseline_slots),
                operation=operation,
                allowed_slots=tuple(allowed_slots),
                removal_allowed=bool(removal_allowed),
                target_slots=normalize_slots(target_slots),
                total_price_rub=total_price_rub,
                budget_max_rub=budget_max_rub,
                previous_slots=(
                    normalize_slots(previous_slots)
                    if previous_slots is not None
                    else None
                ),
                expected_post_slots=(
                    normalize_slots(expected_post_slots)
                    if expected_post_slots is not None
                    else None
                ),
                created_at=now,
                expires_at=now + self._ttl,
            )
            self._entries[opaque] = entry
            return entry

    def get(self, proposal_id: str | None, owner_key: str) -> RegisteredProposal | None:
        """Return the record only for its verified owner; expired/missing -> None."""
        if not proposal_id or not isinstance(proposal_id, str):
            return None
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            entry = self._entries.get(proposal_id)
            if entry is None:
                return None
            if entry.owner_key != owner_key:
                # Do not reveal existence of another owner's proposal.
                return None
            return entry

    def mark_validated(
        self,
        proposal_id: str,
        owner_key: str,
        *,
        total_price_rub: Decimal | None,
        signature: str | None,
    ) -> str | None:
        """Record a successful validation and issue its confirmation token.

        Validation is never an application: `status` becomes `validated` and the
        application counter stays untouched. Only a later `mark_applied` for
        this exact token marks the proposal as applied.
        """
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            entry = self._entries.get(proposal_id)
            if entry is None or entry.owner_key != owner_key:
                return None
            token = f"cnf_{secrets.token_urlsafe(18)}"
            entry.validation_token = token
            entry.validated_at = now
            entry.validated_total_rub = total_price_rub
            entry.validated_signature = signature
            entry.status = "validated"
            return token

    def mark_applied(
        self,
        proposal_id: str,
        owner_key: str,
        revision: int | None,
        *,
        token: str | None = None,
    ) -> bool:
        """Mark a proposal applied after the real client-side mutation.

        When a confirmation `token` is supplied it must match the latest
        validated snapshot; an unknown, stale or foreign token never marks the
        proposal as applied.
        """
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            entry = self._entries.get(proposal_id)
            if entry is None or entry.owner_key != owner_key:
                return False
            if token is not None and entry.validation_token != token:
                return False
            entry.status = "restored" if entry.application_count > 0 else "applied"
            entry.application_count += 1
            if revision is not None and revision not in entry.applied_revisions:
                entry.applied_revisions.append(revision)
            return True

    def cleanup(self) -> int:
        with self._lock:
            before = len(self._entries)
            self._cleanup_locked(time.monotonic())
            return before - len(self._entries)

    def size(self) -> int:
        with self._lock:
            self._cleanup_locked(time.monotonic())
            return len(self._entries)

    def reset(self) -> None:
        with self._lock:
            self._entries.clear()
            self.expired_reclaimed = 0
            self.evicted = 0


proposal_registry = ProposalRegistry()


__all__ = [
    "ProposalRegistry",
    "RegisteredProposal",
    "normalize_slots",
    "proposal_registry",
]
