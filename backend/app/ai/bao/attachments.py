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
            if len(self._entries) >= self._max_entries:
                _, dropped = self._entries.popitem(last=False)
                dropped.clear()
            while (
                self._owner_bytes_locked(owner) + len(image.data)
                > self._max_owner_bytes
                or self._process_bytes_locked() + len(image.data)
                > self._max_process_bytes
            ):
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

    def release(self, attachment_id: str | None, owner: str) -> bool:
        if not attachment_id:
            return False
        with self._lock:
            item = self._entries.get(attachment_id)
            if item is None or item.owner != owner:
                return False
            self._entries.pop(attachment_id, None)
            item.clear()
            return True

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
