"""Bounded, owner-scoped registry of prepared administrative changes.

The Editor Agent only *prepares* a change: it computes the exact absolute target,
the values an undo would restore and the conditions under which neither may be
applied. Nothing in this module writes to the database. The only write path lives
in `app.ai.bao.execution` and is reached exclusively from the protected
administrative HTTP endpoints after a real click.

Records expire 30 minutes after the last successful change, are bounded in
number, and are visible only to the administrator that created them. A full
registry refuses new registrations instead of silently destroying a valid
existing proposal and the attachment material it still owns.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal

from app.ai.bao.schemas import (
    ProposalChange,
    ProposalState,
    ProposalTarget,
    ProposalView,
)
from app.schemas.admin_products import (
    AdminProductDetailOut,
    AdminProductUpdate,
    CharacteristicDefinitionsOut,
)
from app.services.errors import ServiceError

DEFAULT_TTL_SECONDS = 1800.0
DEFAULT_MAX_ENTRIES = 256


class ProposalCapacityExceededError(ServiceError):
    """Process-wide proposal registry is full (HTTP 503).

    Expected business-capacity refusal, never an out-of-memory condition: new
    registration is rejected so valid proposals stay applicable.
    """

    status_code = 503
    code = "ai_proposal_capacity_exhausted"

    def __init__(self, message: str = "Proposal registry capacity exhausted") -> None:
        super().__init__(message)


TransitionAction = Literal["apply", "undo", "discard"]

PRODUCT_FIELDS: tuple[str, ...] = (
    "name",
    "sku",
    "slug",
    "product_type_id",
    "manufacturer_id",
    "price",
    "stock_quantity",
    "on_sale",
    "is_active",
    "listed_at",
    "description",
    "color",
    "graphics_chip_brand",
    "characteristics",
)
REVIEW_FIELDS: tuple[str, ...] = (
    "author_name",
    "rating",
    "body",
    "is_published",
    "store_reply",
    "displayed_at",
)

FIELD_LABELS: dict[str, str] = {
    "name": "Название",
    "sku": "Артикул",
    "slug": "Слаг",
    "product_type_id": "Тип товара",
    "manufacturer_id": "Производитель",
    "price": "Цена",
    "stock_quantity": "Остаток",
    "on_sale": "Акция",
    "is_active": "Публикация",
    "listed_at": "Дата публикации",
    "description": "Описание",
    "color": "Цвет",
    "graphics_chip_brand": "Бренд графического чипа",
    "characteristics": "Характеристики",
    "gallery": "Фотографии",
    "author_name": "Автор",
    "rating": "Оценка",
    "body": "Текст отзыва",
    "is_published": "Публикация отзыва",
    "store_reply": "Ответ магазина",
    "displayed_at": "Дата отзыва",
}


@dataclass(frozen=True)
class TransitionRecord:
    """Result of one confirmed transition (idempotent by `transition_id`)."""

    transition_id: str
    action: TransitionAction
    at: float
    view: ProposalView
    changed_fields: tuple[str, ...] = ()
    invalidated: tuple[str, ...] = ()


@dataclass
class ProposalRecord:
    proposal_id: str
    owner: str
    operation: str
    target: ProposalTarget
    changes: list[ProposalChange]
    payload: dict[str, Any]
    before: dict[str, dict[str, Any]]
    after: dict[str, dict[str, Any]]
    versions: dict[str, datetime] = field(default_factory=dict)
    attachments: list[str] = field(default_factory=list)
    recovery_attachments: list[str] = field(default_factory=list)
    image_ids: list[int] = field(default_factory=list)
    revision: int = 1
    state: ProposalState = "ready"
    applied: bool = False
    applied_entities: dict[str, Any] = field(default_factory=dict)
    transitions: dict[str, TransitionRecord] = field(default_factory=dict)
    note: str | None = None
    created_at: float = field(default_factory=time.monotonic)
    expires_at: float = 0.0
    _lock: threading.Lock = field(
        default_factory=threading.Lock, repr=False, compare=False
    )

    def expired(self, now: float) -> bool:
        return now >= self.expires_at

    def extend(self, now: float, ttl: float) -> None:
        self.expires_at = now + ttl


class BAOProposalRegistry:
    """Thread-safe bounded store of prepared administrative proposals."""

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
    ) -> None:
        self._ttl = max(1.0, float(ttl_seconds))
        self._max_entries = max(1, int(max_entries))
        self._entries: OrderedDict[str, ProposalRecord] = OrderedDict()
        self._lock = threading.Lock()
        self.expired_reclaimed = 0
        self.rejected = 0

    # -- storage ---------------------------------------------------------

    def _cleanup_locked(self, now: float) -> None:
        stale = [key for key, record in self._entries.items() if record.expired(now)]
        for key in stale:
            record = self._entries.pop(key, None)
            if record is not None:
                _release_record_attachments(record)
            self.expired_reclaimed += 1

    def create(
        self,
        *,
        owner: str,
        operation: str,
        target: ProposalTarget,
        changes: list[ProposalChange],
        payload: dict[str, Any],
        before: dict[str, dict[str, Any]],
        after: dict[str, dict[str, Any]],
        versions: dict[str, datetime] | None = None,
        attachments: list[str] | None = None,
        recovery_attachments: list[str] | None = None,
        image_ids: list[int] | None = None,
        note: str | None = None,
    ) -> ProposalRecord:
        now = time.monotonic()
        with self._lock:
            # Expired records are reclaimed first; a valid proposal and the
            # attachment material it owns are never silently destroyed.
            self._cleanup_locked(now)
            if len(self._entries) >= self._max_entries:
                self.rejected += 1
                raise ProposalCapacityExceededError()
            proposal_id = f"bao_{secrets.token_urlsafe(18)}"
            while proposal_id in self._entries:
                proposal_id = f"bao_{secrets.token_urlsafe(18)}"
            record = ProposalRecord(
                proposal_id=proposal_id,
                owner=owner,
                operation=operation,
                target=target,
                changes=changes,
                payload=payload,
                before=before,
                after=after,
                versions=dict(versions or {}),
                attachments=list(attachments or []),
                recovery_attachments=list(recovery_attachments or []),
                image_ids=list(image_ids or []),
                note=note,
                created_at=now,
                expires_at=now + self._ttl,
            )
            self._entries[proposal_id] = record
            return record

    def get(self, proposal_id: str | None, owner: str) -> ProposalRecord | None:
        """Return the record only for its verified owner; expired/missing -> None."""
        if not proposal_id or not isinstance(proposal_id, str):
            return None
        now = time.monotonic()
        with self._lock:
            self._cleanup_locked(now)
            record = self._entries.get(proposal_id)
            if record is None or record.owner != owner:
                return None
            return record

    def peek(self, proposal_id: str | None, owner: str) -> ProposalRecord | None:
        """Owner-scoped read that still returns an expired record once (for `expired`)."""
        if not proposal_id or not isinstance(proposal_id, str):
            return None
        with self._lock:
            record = self._entries.get(proposal_id)
            if record is None or record.owner != owner:
                return None
            return record

    def discard(self, proposal_id: str, owner: str) -> ProposalRecord | None:
        with self._lock:
            record = self._entries.get(proposal_id)
            if record is None or record.owner != owner:
                return None
            self._entries.pop(proposal_id, None)
            _release_record_attachments(record)
            return record

    def discard_owner(self, owner: str) -> int:
        """Drop every proposal of one owner/session and release its attachments."""
        with self._lock:
            keys = [
                key for key, record in self._entries.items() if record.owner == owner
            ]
            for key in keys:
                record = self._entries.pop(key, None)
                if record is not None:
                    _release_record_attachments(record)
            return len(keys)

    def ttl(self) -> float:
        return self._ttl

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
            for record in self._entries.values():
                _release_record_attachments(record)
            self._entries.clear()
            self.expired_reclaimed = 0
            self.rejected = 0


def _release_record_attachments(record: ProposalRecord) -> None:
    ids = list(dict.fromkeys([*record.attachments, *record.recovery_attachments]))
    if not ids:
        return
    from app.ai.bao.attachments import attachment_store

    # Only bytes this proposal actually owns are released: an unclaimed file is
    # still request-owned and must never belong to another proposal.
    attachment_store.release_proposal(record.proposal_id, record.owner)
    record.attachments.clear()
    record.recovery_attachments.clear()


class ProposalAttachmentUnavailableError(RuntimeError):
    """A registered proposal could not take ownership of a required attachment."""

    def __init__(self, rejected: list[str]) -> None:
        super().__init__("Proposal attachments are unavailable")
        self.rejected = rejected


def register_proposal_with_attachments(
    deps: Any,
    *,
    attachments: list[str] | None = None,
    recovery_attachments: list[str] | None = None,
    **kwargs: Any,
) -> ProposalRecord:
    """Register a proposal, then transfer ownership of its required attachments.

    Ownership moves only after the proposal is registered. If any required
    attachment cannot be claimed (missing, expired, foreign, wrong purpose or
    already bound to another proposal), the registration is discarded so normal
    request cleanup still releases the files. A full registry raises
    `ProposalCapacityExceededError` and claims nothing at all.
    """
    record = bao_proposal_registry.create(
        attachments=attachments,
        recovery_attachments=recovery_attachments,
        **kwargs,
    )
    required = list(dict.fromkeys([*record.attachments, *record.recovery_attachments]))
    if required:
        _, rejected = deps.transfer_attachment_ownership(
            required,
            proposal_id=record.proposal_id,
            proposal_expires_at=record.expires_at,
        )
        if rejected:
            # All-or-nothing claim: nothing changed owner, the record goes away
            # and the request keeps its files for normal cleanup.
            bao_proposal_registry.discard(record.proposal_id, record.owner)
            raise ProposalAttachmentUnavailableError(rejected)
    return record


bao_proposal_registry = BAOProposalRegistry()


# ── Canonical field values ───────────────────────────────────────────────────


def characteristic_canonical(items: list[Any]) -> dict[str, Any]:
    """Canonical, comparable form of a product's stored characteristics."""
    result: dict[str, Any] = {}
    for item in items:
        code = getattr(item, "code", None) or (
            item.get("code") if isinstance(item, dict) else None
        )
        if not code:
            continue
        options = getattr(item, "options", None)
        if options is None and isinstance(item, dict):
            options = item.get("options")
        if options:
            pairs = tuple(
                sorted(
                    (
                        int(
                            option.option_id
                            if not isinstance(option, dict)
                            else option["option_id"]
                        ),
                        int(
                            option.quantity
                            if not isinstance(option, dict)
                            else option.get("quantity", 1)
                        ),
                    )
                    for option in options
                )
            )
            result[code] = ("options", pairs)
            continue
        value = getattr(item, "value", None)
        if value is None and isinstance(item, dict):
            value = item.get("value")
        editor = getattr(item, "editor", None) or (
            item.get("editor") if isinstance(item, dict) else None
        )
        if (
            editor == "dimensions"
            and isinstance(value, (list, tuple))
            and len(value) == 3
        ):
            result[code] = ("dimensions", tuple(str(part) for part in value))
        elif editor == "numeric" and value is not None:
            result[code] = ("numeric", str(value))
        elif value is None or value == "" or value == []:
            result[code] = ("empty", ())
        else:
            result[code] = (
                "value",
                value if isinstance(value, (str, int, float, bool)) else str(value),
            )
    return result


def product_field_values(detail: AdminProductDetailOut) -> dict[str, Any]:
    """The canonical value of every editable product field of one stored record."""
    return {
        "name": detail.name,
        "sku": detail.sku,
        "slug": detail.slug,
        "product_type_id": detail.product_type.id,
        "manufacturer_id": detail.manufacturer.id,
        "price": _decimal(detail.price),
        "stock_quantity": detail.stock_quantity,
        "on_sale": detail.on_sale,
        "is_active": detail.is_active,
        "listed_at": detail.listed_at,
        "description": detail.description,
        "color": detail.color,
        "graphics_chip_brand": detail.graphics_chip_brand,
        "characteristics": characteristic_canonical(detail.characteristics),
    }


def review_field_values(review: Any) -> dict[str, Any]:
    """The canonical value of every editable review field of one stored record."""
    return {
        "author_name": review.author_name,
        "rating": review.rating,
        "body": review.body,
        "is_published": review.is_published,
        "store_reply": review.store_reply,
        "displayed_at": _utc(review.displayed_at),
    }


def _decimal(value: Any) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def characteristic_inputs(
    changed: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Translate canonical characteristic values into `CharacteristicValueIn` payloads."""
    values: list[dict[str, Any]] = []
    removals: list[str] = []
    for code, spec in dict(changed.get("characteristics") or {}).items():
        kind = spec[0]
        if kind == "empty":
            removals.append(code)
        elif kind == "options":
            values.append(
                {
                    "code": code,
                    "options": [
                        {"option_id": int(option_id), "quantity": int(quantity)}
                        for option_id, quantity in spec[1]
                    ],
                }
            )
        elif kind == "dimensions":
            values.append({"code": code, "dimensions": [str(part) for part in spec[1]]})
        elif kind == "numeric":
            values.append({"code": code, "numeric_value": str(spec[1])})
        elif kind == "value":
            # Boolean and scalar selections are dictionary-backed in this project.
            values.append(
                {"code": code, "options": [{"option_id": int(spec[1]), "quantity": 1}]}
            )
    removals.extend(code for code in dict(changed.get("remove_characteristics") or {}))
    return values, list(dict.fromkeys(removals))


def product_update_model(changed: dict[str, Any]) -> AdminProductUpdate:
    """Build the strict update model from canonical changed fields only."""
    kwargs: dict[str, Any] = {}
    for field_name in PRODUCT_FIELDS:
        if field_name in changed and field_name != "characteristics":
            kwargs[field_name] = changed[field_name]
    if "characteristics" in changed:
        values, removals = characteristic_inputs(changed)
        if values:
            kwargs["characteristics"] = values
        if removals:
            kwargs["remove_characteristics"] = removals
    return AdminProductUpdate(**kwargs)


def resolve_characteristic_values(
    definitions: CharacteristicDefinitionsOut,
    requested: dict[str, list[str]],
) -> tuple[dict[str, Any], list[str], list[str], list[str]]:
    """Resolve administrator-supplied values against the real dictionary.

    Returns `(canonical, unknown_codes, unknown_values, missing_required)`.
    New dictionary options are never invented: the administrative product
    contract accepts only existing option ids.
    """
    by_code = {field.code: field for field in definitions.fields}
    canonical: dict[str, Any] = {}
    unknown_codes: list[str] = []
    unknown_values: list[str] = []
    for raw_code, raw_values in requested.items():
        code = raw_code.strip().lower()
        definition = by_code.get(code) or by_code.get(raw_code)
        if definition is None:
            unknown_codes.append(raw_code)
            continue
        values = [str(value).strip() for value in raw_values if str(value).strip()]
        if not values:
            canonical[definition.code] = ("empty", ())
            continue
        if definition.editor == "dimensions":
            parts = [
                part
                for value in values
                for part in value.replace("x", " ").replace("х", " ").split()
            ]
            if len(parts) != 3:
                unknown_values.append(f"{raw_code}: {' '.join(values)}")
            else:
                canonical[definition.code] = ("dimensions", tuple(parts))
            continue
        if definition.editor == "numeric":
            canonical[definition.code] = ("numeric", values[0])
            continue
        options = {
            option.value.strip().casefold(): option.option_id
            for option in definition.options
        }
        pairs: dict[int, int] = {}
        for value in values:
            quantity = 1
            text = value
            lowered = value.casefold()
            for separator in (" x ", " * ", "×"):
                if separator in lowered:
                    head, tail = lowered.rsplit(separator, 1)
                    if tail.strip().isdigit():
                        quantity = max(1, int(tail.strip()))
                        text = head.strip()
                    break
            option_id = options.get(text.casefold())
            if option_id is None:
                unknown_values.append(f"{raw_code}: {value}")
                continue
            pairs[option_id] = pairs.get(option_id, 0) + quantity
        if pairs:
            canonical[definition.code] = ("options", tuple(sorted(pairs.items())))
    missing_required = [
        field.name
        for field in definitions.fields
        if field.is_required and field.code not in canonical
    ]
    return canonical, unknown_codes, unknown_values, missing_required


__all__ = [
    "DEFAULT_MAX_ENTRIES",
    "DEFAULT_TTL_SECONDS",
    "FIELD_LABELS",
    "PRODUCT_FIELDS",
    "REVIEW_FIELDS",
    "BAOProposalRegistry",
    "ProposalAttachmentUnavailableError",
    "ProposalCapacityExceededError",
    "ProposalRecord",
    "TransitionRecord",
    "bao_proposal_registry",
    "characteristic_canonical",
    "characteristic_inputs",
    "product_field_values",
    "product_update_model",
    "register_proposal_with_attachments",
    "resolve_characteristic_values",
    "review_field_values",
]
