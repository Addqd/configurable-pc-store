"""Owner-scoped, bounded, temporary registry of verified BAO results.

Every opaque `Ref` handed to the model points at exactly one recorded server
result: its kind, the verified owner (administrator id) and an expiry. A ref
never proves rights by itself — `resolve` returns `None` for a foreign owner or
an expired entry, and every consumer re-validates the referenced entity against
the current database state.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any

DEFAULT_TTL_SECONDS = 1800.0
DEFAULT_MAX_ENTRIES = 512


@dataclass(frozen=True)
class RefRecord:
    ref: str
    kind: str
    owner: str
    payload: Any
    filters: dict[str, Any] = field(default_factory=dict)
    created_at: float = 0.0
    expires_at: float = 0.0

    def expired(self, now: float) -> bool:
        return now >= self.expires_at


class ReferenceRegistry:
    """Thread-safe bounded store of verified results with TTL expiration."""

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
    ) -> None:
        self._ttl = max(1.0, float(ttl_seconds))
        self._max_entries = max(1, int(max_entries))
        self._entries: OrderedDict[str, RefRecord] = OrderedDict()
        self._lock = threading.Lock()
        self.expired_reclaimed = 0
        self.evicted = 0

    def _cleanup_locked(self, now: float) -> None:
        stale = [key for key, record in self._entries.items() if record.expired(now)]
        for key in stale:
            self._entries.pop(key, None)
            self.expired_reclaimed += 1

    def register(
        self,
        *,
        kind: str,
        owner: str,
        payload: Any,
        filters: dict[str, Any] | None = None,
        ttl_seconds: float | None = None,
    ) -> RefRecord:
        now = time.monotonic()
        ttl = self._ttl if ttl_seconds is None else max(1.0, float(ttl_seconds))
        with self._lock:
            self._cleanup_locked(now)
            while len(self._entries) >= self._max_entries:
                self._entries.popitem(last=False)
                self.evicted += 1
            key = f"ref_{secrets.token_urlsafe(16)}"
            while key in self._entries:
                key = f"ref_{secrets.token_urlsafe(16)}"
            record = RefRecord(
                ref=key,
                kind=kind,
                owner=owner,
                payload=payload,
                filters=dict(filters or {}),
                created_at=now,
                expires_at=now + ttl,
            )
            self._entries[key] = record
            return record

    def resolve(self, ref: str | None, owner: str) -> RefRecord | None:
        """Return the record only for its verified owner; expired/foreign -> None."""
        if not ref or not isinstance(ref, str):
            return None
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            record = self._entries.get(ref)
            if record is None or record.owner != owner:
                return None
            return record

    def drop(self, ref: str | None, owner: str) -> None:
        if not ref:
            return
        with self._lock:
            record = self._entries.get(ref)
            if record is not None and record.owner == owner:
                self._entries.pop(ref, None)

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


reference_registry = ReferenceRegistry()


def product_ids_of(payload: Any) -> list[int]:
    """Product ids referenced by a recorded result (bounded, order preserved)."""
    ids: list[int] = []

    def add(value: Any) -> None:
        if (
            isinstance(value, int)
            and not isinstance(value, bool)
            and value > 0
            and value not in ids
        ):
            ids.append(value)

    if payload is None:
        return ids
    items = getattr(payload, "items", None)
    if items is None:
        items = getattr(payload, "rows", None)
    if items is None and hasattr(payload, "candidates"):
        items = payload.candidates
    if items is None and hasattr(payload, "products"):
        products = payload.products
        items = getattr(products, "items", None) if products is not None else None
    for item in items or []:
        add(getattr(item, "product_id", None))
    product = getattr(payload, "product", None)
    if product is not None:
        add(getattr(product, "product_id", None))
        if not ids:
            add(getattr(payload, "id", None))
    return ids


__all__ = [
    "DEFAULT_MAX_ENTRIES",
    "DEFAULT_TTL_SECONDS",
    "RefRecord",
    "ReferenceRegistry",
    "product_ids_of",
    "reference_registry",
]
