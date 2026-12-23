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

from app.ai.uxo.schemas import AuthorizedOperation
from app.schemas.build import VALID_SLOTS, Slot

DEFAULT_TTL_SECONDS = 1800.0
DEFAULT_MAX_ENTRIES = 256


@dataclass
class AppliedApplication:
    """Identity of the last accepted acknowledgement of one proposal."""

    token: str | None
    draft_id: str | None
    draft_revision: int | None
    signature: str | None
    total_price_rub: Decimal | None
    at: float


@dataclass(frozen=True)
class ApplicationOutcome:
    """Atomic result of one acknowledgement attempt."""

    applied: bool
    code: str | None = None
    duplicate: bool = False
    status: str | None = None
    total_price_rub: Decimal | None = None
    token: str | None = None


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
    # Draft identity and pre-application revision of the exact validated snapshot.
    validated_draft_id: str | None = None
    validated_draft_revision: int | None = None
    # Identity of the last accepted acknowledgement (for idempotent replays).
    last_application: AppliedApplication | None = None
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
        draft_id: str | None = None,
        draft_revision: int | None = None,
    ) -> str | None:
        """Record a successful validation and issue its confirmation token.

        Validation is never an application: `status` becomes `validated` and the
        application counter stays untouched. Only a later acknowledgement for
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
            entry.validated_draft_id = draft_id
            entry.validated_draft_revision = draft_revision
            entry.status = "validated"
            return token

    def _apply_locked(
        self,
        entry: RegisteredProposal,
        now: float,
        *,
        token: str | None,
        draft_id: str | None,
        draft_revision: int | None,
        signature: str | None,
        total_price_rub: Decimal | None,
    ) -> ApplicationOutcome:
        """Idempotent application bookkeeping; caller holds the lock."""
        last = entry.last_application
        identity = (token, draft_id, draft_revision, signature)
        if last is not None:
            last_identity = (
                last.token,
                last.draft_id,
                last.draft_revision,
                last.signature,
            )
            if identity == last_identity:
                # Identical replay of an already accepted acknowledgement (for
                # example after a lost HTTP response): success without counting
                # the same application twice and without a new revision/snapshot.
                return ApplicationOutcome(True, duplicate=True, status=entry.status)
            if token is not None and token == last.token:
                # One validated snapshot can never be applied twice with
                # different data (revision/signature/draft changed under the
                # same token).
                return ApplicationOutcome(False, "revision_mismatch")
            # A genuine restoration must come from a later validation that
            # followed an actual draft change.
            if (
                last.at is not None
                and entry.validated_at is not None
                and entry.validated_at < last.at
            ):
                return ApplicationOutcome(False, "stale_validation")
        entry.last_application = AppliedApplication(
            token=token,
            draft_id=draft_id,
            draft_revision=draft_revision,
            signature=signature,
            total_price_rub=total_price_rub,
            at=now,
        )
        entry.status = "restored" if entry.application_count > 0 else "applied"
        entry.application_count += 1
        if draft_revision is not None and draft_revision not in entry.applied_revisions:
            entry.applied_revisions.append(draft_revision)
        return ApplicationOutcome(True, duplicate=False, status=entry.status)

    def complete_application(
        self,
        proposal_id: str,
        owner_key: str,
        *,
        token: str | None,
        draft_id: str | None,
        draft_revision: int | None,
        signature: str | None,
        current_total_rub: Decimal | None = None,
        total_signature: str | None = None,
    ) -> ApplicationOutcome:
        """Atomically verify and record one acknowledgement.

        Every identifier is checked against the validated snapshot under the
        registry lock: verified owner, expiry, confirmation token, draft
        identity, expected post-application signature, expected post-application
        revision and the validated total. Rechecking happens after any
        asynchronous catalog work, so a concurrent state change can never be
        acknowledged with stale assumptions.
        """
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            entry = self._entries.get(proposal_id)
            if entry is None or entry.owner_key != owner_key or entry.expired(now):
                return ApplicationOutcome(False, "proposal_expired")
            if entry.validation_token is None or token != entry.validation_token:
                return ApplicationOutcome(False, "stale_validation")
            # Catalogue price moved since validation: the old confirmation is
            # invalidated and a fresh token is issued for the new amount.
            if (
                current_total_rub is not None
                and entry.validated_total_rub is not None
                and total_signature == entry.validated_signature
                and current_total_rub != entry.validated_total_rub
            ):
                fresh = f"cnf_{secrets.token_urlsafe(18)}"
                entry.validation_token = fresh
                entry.validated_at = now
                entry.validated_total_rub = current_total_rub
                return ApplicationOutcome(
                    False,
                    "changed_price",
                    total_price_rub=current_total_rub,
                    token=fresh,
                )
            if entry.draft_id is not None and draft_id != entry.draft_id:
                return ApplicationOutcome(False, "draft_mismatch")
            if (
                entry.validated_signature is not None
                and signature != entry.validated_signature
            ):
                return ApplicationOutcome(False, "signature_mismatch")
            expected_post: int | None = None
            if entry.validated_draft_revision is not None:
                # The real configurator mutation always advances the revision by one.
                expected_post = entry.validated_draft_revision + 1
            if expected_post is not None and draft_revision != expected_post:
                return ApplicationOutcome(False, "revision_mismatch")
            return self._apply_locked(
                entry,
                now,
                token=token,
                draft_id=draft_id,
                draft_revision=draft_revision,
                signature=signature,
                total_price_rub=entry.validated_total_rub,
            )

    def mark_applied(
        self,
        proposal_id: str,
        owner_key: str,
        revision: int | None,
        *,
        token: str | None = None,
        draft_id: str | None = None,
        signature: str | None = None,
    ) -> bool:
        """Record an application after the real client-side mutation.

        When a confirmation `token` is supplied it must match the latest
        validated snapshot; an unknown, stale or foreign token never marks the
        proposal as applied. Repeating the identical acknowledgement is a no-op
        success that never increments the application counter twice.
        """
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            entry = self._entries.get(proposal_id)
            if entry is None or entry.owner_key != owner_key or entry.expired(now):
                return False
            if token is not None and entry.validation_token != token:
                return False
            outcome = self._apply_locked(
                entry,
                now,
                token=token,
                draft_id=draft_id,
                draft_revision=revision,
                signature=signature,
                total_price_rub=entry.validated_total_rub,
            )
            return outcome.applied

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
    "ApplicationOutcome",
    "AppliedApplication",
    "ProposalRegistry",
    "RegisteredProposal",
    "normalize_slots",
    "proposal_registry",
]
