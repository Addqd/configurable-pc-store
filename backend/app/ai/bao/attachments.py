"""Bounded, owner-scoped attachment store with two separate lifetimes.

Only the three approved image scenarios exist:

* `search` — a photograph uploaded for identification. Validated in memory,
  used once and released immediately after recognition (success, error, timeout
  or cancellation alike). It is never stored, never published, never kept in the
  conversation history.
* `publish` — files the administrator explicitly attached for the product
  gallery. Kept only until the prepared proposal is applied, discarded or
  expires, and bounded per administrator and per process.

Capacity policy: genuinely expired entries are reclaimed first; live files of
another administrator, of an active operation or of a valid proposal are never
silently evicted. A request that would exceed the owner quota or the
process-wide capacity is refused with a typed domain error, leaving every
existing attachment untouched.

No bytes are ever written to disk, a database, a log or a model prompt.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Literal

from app.ai.shared.image_input import RequestImage
from app.services.errors import ServiceError

AttachmentPurpose = Literal["search", "publish"]

SEARCH_TTL_SECONDS = 300.0
PUBLISH_TTL_SECONDS = 1800.0
MAX_ENTRIES = 64
MAX_PROCESS_BYTES = 60 * 1024 * 1024
MAX_OWNER_BYTES = 24 * 1024 * 1024


class AttachmentCapacityError(ServiceError):
    """Expected refusal caused by a bounded attachment capacity (never an OOM)."""

    status_code = 503
    code = "ai_attachment_capacity_exhausted"

    def __init__(self, message: str = "Attachment storage capacity exhausted") -> None:
        super().__init__(message)


class AttachmentQuotaExceededError(AttachmentCapacityError):
    """The requesting administrator reached their own attachment quota (HTTP 429)."""

    status_code = 429
    code = "ai_attachment_quota_exceeded"

    def __init__(self, message: str = "Attachment quota exceeded") -> None:
        super().__init__(message)


class AttachmentStorageFullError(AttachmentCapacityError):
    """Process-wide attachment capacity is exhausted (HTTP 503)."""

    status_code = 503
    code = "ai_attachment_capacity_exhausted"

    def __init__(self, message: str = "Attachment storage capacity exhausted") -> None:
        super().__init__(message)


@dataclass
class StoredAttachment:
    attachment_id: str
    owner: str
    purpose: AttachmentPurpose
    filename: str
    media_type: str
    size: int
    created_at: float
    expires_at: float
    _image: RequestImage
    # Set when a registered proposal takes ownership; request cleanup must
    # never release a bound attachment.
    proposal_id: str | None = None
    # Number of operations currently using the material (apply/restore).
    # Protected by the store lock.
    pins: int = 0

    @property
    def data(self) -> bytes:
        return self._image.data

    @property
    def width(self) -> int:
        return self._image.width

    @property
    def height(self) -> int:
        return self._image.height

    def expired(self, now: float) -> bool:
        return now >= self.expires_at

    def clear(self) -> None:
        """Drop the application-owned bytes immediately (idempotent)."""
        self._image.clear()


class AttachmentStore:
    """Thread-safe bounded in-memory attachment storage."""

    def __init__(
        self,
        *,
        search_ttl: float = SEARCH_TTL_SECONDS,
        publish_ttl: float = PUBLISH_TTL_SECONDS,
        max_entries: int = MAX_ENTRIES,
        max_process_bytes: int = MAX_PROCESS_BYTES,
        max_owner_bytes: int = MAX_OWNER_BYTES,
    ) -> None:
        self._search_ttl = search_ttl
        self._publish_ttl = publish_ttl
        self._max_entries = max_entries
        self._max_process_bytes = max_process_bytes
        self._max_owner_bytes = max_owner_bytes
        self._entries: OrderedDict[str, StoredAttachment] = OrderedDict()
        self._lock = threading.Lock()

    def _cleanup_locked(self, now: float) -> None:
        # Only genuinely expired entries are reclaimed, and never material that
        # an operation in progress is currently using.
        stale = [
            key
            for key, item in self._entries.items()
            if item.expired(now) and item.pins == 0
        ]
        for key in stale:
            item = self._entries.pop(key, None)
            if item is not None:
                item.clear()

    def _owner_bytes_locked(self, owner: str) -> int:
        return sum(item.size for item in self._entries.values() if item.owner == owner)

    def _process_bytes_locked(self) -> int:
        return sum(item.size for item in self._entries.values())

    def put(
        self,
        *,
        owner: str,
        purpose: AttachmentPurpose,
        image: RequestImage,
        filename: str,
    ) -> StoredAttachment:
        """Store one validated attachment or refuse with a typed capacity error.

        Quota check, capacity check and insertion happen under the same lock, and
        nothing live is ever evicted: a refusal leaves every existing valid
        attachment (own, foreign, proposal-owned or recovery material) intact.
        """
        now = time.monotonic()
        ttl = self._search_ttl if purpose == "search" else self._publish_ttl
        size = len(image.data)
        with self._lock:
            self._cleanup_locked(now)
            if self._owner_bytes_locked(owner) + size > self._max_owner_bytes:
                raise AttachmentQuotaExceededError()
            if (
                len(self._entries) >= self._max_entries
                or self._process_bytes_locked() + size > self._max_process_bytes
            ):
                raise AttachmentStorageFullError()
            attachment_id = f"ref_att_{secrets.token_urlsafe(14)}"
            while attachment_id in self._entries:
                attachment_id = f"ref_att_{secrets.token_urlsafe(14)}"
            stored = StoredAttachment(
                attachment_id=attachment_id,
                owner=owner,
                purpose=purpose,
                filename=filename[:160],
                media_type=image.media_type,
                size=size,
                created_at=now,
                expires_at=now + ttl,
                _image=image,
            )
            self._entries[attachment_id] = stored
            return stored

    def get(
        self,
        attachment_id: str | None,
        owner: str,
        *,
        purpose: AttachmentPurpose | None = None,
    ) -> StoredAttachment | None:
        if not attachment_id or not isinstance(attachment_id, str):
            return None
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            item = self._entries.get(attachment_id)
            if item is None or item.owner != owner:
                return None
            if purpose is not None and item.purpose != purpose:
                return None
            return item

    def release(
        self,
        attachment_id: str | None,
        owner: str,
        *,
        proposal_id: str | None = None,
    ) -> bool:
        if not attachment_id:
            return False
        with self._lock:
            item = self._entries.get(attachment_id)
            if item is None or item.owner != owner:
                return False
            if proposal_id is not None and item.proposal_id != proposal_id:
                return False
            self._entries.pop(attachment_id, None)
            item.clear()
            return True

    def release_unowned(self, attachment_id: str | None, owner: str) -> bool:
        """Release a request-owned attachment; never a proposal-owned one."""
        if not attachment_id:
            return False
        with self._lock:
            item = self._entries.get(attachment_id)
            if item is None or item.owner != owner or item.proposal_id is not None:
                return False
            self._entries.pop(attachment_id, None)
            item.clear()
            return True

    def claim_for_proposal(
        self,
        attachment_ids: Sequence[str],
        owner: str,
        *,
        proposal_id: str,
        expires_at: float,
    ) -> tuple[list[str], list[str]]:
        """Bind owner-scoped publication attachments to one registered proposal.

        All-or-nothing: validation and binding happen under one lock, and if any
        requested file is missing, expired, foreign, of the wrong purpose or
        bound to another proposal, nothing is claimed at all. The attachment
        lifetime is aligned with the proposal so an undo copy can never expire
        before the proposal that needs it.
        """
        now = time.monotonic()
        claimed: list[str] = []
        rejected: list[str] = []
        unique = [
            attachment_id
            for attachment_id in dict.fromkeys(attachment_ids)
            if attachment_id
        ]
        with self._lock:
            self._cleanup_locked(now)
            for attachment_id in unique:
                item = self._entries.get(attachment_id)
                if (
                    item is None
                    or item.owner != owner
                    or item.purpose != "publish"
                    or item.expired(now)
                    or (
                        item.proposal_id is not None and item.proposal_id != proposal_id
                    )
                ):
                    rejected.append(attachment_id)
            if rejected:
                # No partial ownership transfer: the request keeps everything.
                return [], rejected
            for attachment_id in unique:
                item = self._entries[attachment_id]
                item.proposal_id = proposal_id
                item.expires_at = max(item.expires_at, expires_at)
                claimed.append(attachment_id)
        return claimed, rejected

    def extend_proposal(self, proposal_id: str, owner: str, expires_at: float) -> int:
        """Extend proposal-bound attachment lifetime with its proposal."""
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            updated = 0
            for item in self._entries.values():
                if item.owner == owner and item.proposal_id == proposal_id:
                    item.expires_at = max(item.expires_at, expires_at)
                    updated += 1
            return updated

    def release_proposal(self, proposal_id: str, owner: str) -> int:
        """Release every attachment owned by one proposal of `owner`."""
        if not proposal_id:
            return 0
        with self._lock:
            keys = [
                key
                for key, item in self._entries.items()
                if item.owner == owner and item.proposal_id == proposal_id
            ]
            for key in keys:
                item = self._entries.pop(key, None)
                if item is not None:
                    item.clear()
            return len(keys)

    @contextmanager
    def pin(self, attachment_ids: Sequence[str], owner: str) -> Iterator[None]:
        """Protect material used by an operation already in progress.

        Pinned entries are never reclaimed by expiration cleanup while the
        operation runs, so applying or restoring a proposal can never lose bytes
        mid-way because their TTL happened to elapse.
        """
        keys: list[str] = []
        ids = [item for item in dict.fromkeys(attachment_ids) if item]
        if ids:
            with self._lock:
                for attachment_id in ids:
                    item = self._entries.get(attachment_id)
                    if item is None or item.owner != owner:
                        continue
                    item.pins += 1
                    keys.append(attachment_id)
        try:
            yield
        finally:
            self._unpin(keys)

    def _unpin(self, keys: Sequence[str]) -> None:
        if not keys:
            return
        with self._lock:
            for key in keys:
                item = self._entries.get(key)
                if item is not None and item.pins > 0:
                    item.pins -= 1

    def release_owner(self, owner: str) -> int:
        with self._lock:
            keys = [key for key, item in self._entries.items() if item.owner == owner]
            for key in keys:
                item = self._entries.pop(key, None)
                if item is not None:
                    item.clear()
            return len(keys)

    def cleanup(self) -> int:
        with self._lock:
            before = len(self._entries)
            self._cleanup_locked(time.monotonic())
            return before - len(self._entries)

    def bytes_used(self, owner: str | None = None) -> int:
        with self._lock:
            self._cleanup_locked(time.monotonic())
            if owner is None:
                return self._process_bytes_locked()
            return self._owner_bytes_locked(owner)

    def size(self) -> int:
        with self._lock:
            self._cleanup_locked(time.monotonic())
            return len(self._entries)

    def reset(self) -> None:
        with self._lock:
            for item in self._entries.values():
                item.clear()
            self._entries.clear()


attachment_store = AttachmentStore()


__all__ = [
    "MAX_OWNER_BYTES",
    "MAX_PROCESS_BYTES",
    "PUBLISH_TTL_SECONDS",
    "SEARCH_TTL_SECONDS",
    "AttachmentCapacityError",
    "AttachmentPurpose",
    "AttachmentQuotaExceededError",
    "AttachmentStorageFullError",
    "AttachmentStore",
    "StoredAttachment",
    "attachment_store",
]
