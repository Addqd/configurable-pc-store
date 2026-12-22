"""Bounded, owner-scoped attachment store with two separate lifetimes.

Only the three approved image scenarios exist:

* `search` — a photograph uploaded for identification. Validated in memory,
  used once and released immediately after recognition (success, error, timeout
  or cancellation alike). It is never stored, never published, never kept in the
  conversation history.
* `publish` — files the administrator explicitly attached for the product
  gallery. Kept only until the prepared proposal is applied, discarded or
  expires, and bounded per administrator and per process.

No bytes are ever written to disk, a database, a log or a model prompt.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from app.ai.shared.image_input import RequestImage

AttachmentPurpose = Literal["search", "publish"]

SEARCH_TTL_SECONDS = 300.0
PUBLISH_TTL_SECONDS = 1800.0
MAX_ENTRIES = 64
MAX_PROCESS_BYTES = 60 * 1024 * 1024
MAX_OWNER_BYTES = 24 * 1024 * 1024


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
        stale = [key for key, item in self._entries.items() if item.expired(now)]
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
        now = time.monotonic()
        ttl = self._search_ttl if purpose == "search" else self._publish_ttl
        with self._lock:
            self._cleanup_locked(now)
            while len(self._entries) >= self._max_entries:
                # Evict a request-owned file first; proposal-owned bytes are only
                # dropped when the bounded entry limit leaves no alternative.
                victim = next(
                    (
                        key
                        for key, item in self._entries.items()
                        if item.proposal_id is None
                    ),
                    next(iter(self._entries), None),
                )
                if victim is None:
                    break
                dropped = self._entries.pop(victim)
                dropped.clear()
            while (
                self._owner_bytes_locked(owner) + len(image.data)
                > self._max_owner_bytes
                or self._process_bytes_locked() + len(image.data)
                > self._max_process_bytes
            ):
                # Prefer dropping unbound publication files: proposal-owned bytes
                # are still referenced by a card the administrator may apply.
                victim = next(
                    (
                        key
                        for key, item in self._entries.items()
                        if item.owner == owner
                        and item.purpose == "publish"
                        and item.proposal_id is None
                    ),
                    None,
                )
                if victim is None:
                    victim = next(
                        (
                            key
                            for key, item in self._entries.items()
                            if item.owner == owner and item.purpose == "publish"
                        ),
                        None,
                    )
                if victim is None:
                    victim = next(
                        (
                            key
                            for key, item in self._entries.items()
                            if item.purpose == "publish" and item.proposal_id is None
                        ),
                        None,
                    )
                if victim is None:
                    victim = next(
                        (
                            key
                            for key, item in self._entries.items()
                            if item.purpose == "publish"
                        ),
                        None,
                    )
                if victim is None:
                    raise MemoryError("Attachment storage limit reached")
                dropped = self._entries.pop(victim)
                dropped.clear()
            attachment_id = f"ref_att_{secrets.token_urlsafe(14)}"
            while attachment_id in self._entries:
                attachment_id = f"ref_att_{secrets.token_urlsafe(14)}"
            stored = StoredAttachment(
                attachment_id=attachment_id,
                owner=owner,
                purpose=purpose,
                filename=filename[:160],
                media_type=image.media_type,
                size=len(image.data),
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

        Returns `(claimed, rejected)`. Only live files of `owner` with purpose
        `publish` that are not already bound to another proposal are claimed.
        The attachment lifetime is aligned with the proposal so an undo copy can
        never expire before the proposal that needs it.
        """
        now = time.monotonic()
        claimed: list[str] = []
        rejected: list[str] = []
        seen: set[str] = set()
        with self._lock:
            self._cleanup_locked(now)
            for attachment_id in attachment_ids:
                if not attachment_id or attachment_id in seen:
                    continue
                seen.add(attachment_id)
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
                    continue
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
    "AttachmentPurpose",
    "AttachmentStore",
    "StoredAttachment",
    "attachment_store",
]
