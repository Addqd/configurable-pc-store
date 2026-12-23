"""The ONLY write path of BAO: apply, undo, restore and discard of a proposal.

Reached exclusively from the protected administrative HTTP endpoints — no model
tool, no prompt text and no conversation message can invoke anything here. Each
transition:

* re-verifies the administrator against the database (role + active status);
* re-checks the proposal revision and the current stored values;
* never overwrites a third-party value;
* is idempotent by `transition_id` (an identical retry returns the stored result
  without a second write);
* writes only the fields the transition actually changes, through the existing
  administrative services (which keep their own validation, versioning, event
  log and cache invalidation).
"""

from __future__ import annotations

import io
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

from fastapi import UploadFile
from sqlalchemy.orm import Session
from starlette.datastructures import Headers

from app.ai.bao.attachments import attachment_store
from app.ai.bao.authorization import AdminIdentity, BAOForbiddenError, require_admin
from app.ai.bao.proposal_state import (
    FieldState,
    classify,
    derive_state,
    unflatten_fields,
    view_of,
)
from app.ai.bao.proposals import ProposalRecord, TransitionRecord, bao_proposal_registry
from app.ai.bao.schemas import (
    ProposalStateResponse,
    ProposalTransitionResponse,
    ProposalView,
)
from app.ai.shared.run_context import ModelRequestGate  # noqa: F401  (shared import kept explicit)
from app.models import User
from app.schemas.admin_products import (
    AdminProductCreate,
    AdminProductUpdate,
    DesiredGalleryItem,
    FullProductCreateMetadata,
    FullProductUpdateMetadata,
)
from app.schemas.admin_reviews import AdminReviewCreate, AdminReviewUpdate
from app.services import (
    product_admin_service,
    review_admin_service,
)
from app.services.errors import ConflictError, ServiceError

TTL_SECONDS = 1800.0


class ProposalUnavailableError(LookupError):
    code = "proposal_unavailable"


class ProposalRevisionError(RuntimeError):
    code = "proposal_revision_mismatch"


@dataclass
class _Reconcile:
    classification: dict[str, dict[str, FieldState]]
    current: dict[str, dict[str, Any]]


def _session(factory: Any) -> Any:
    @contextmanager
    def manager() -> Iterator[Session]:
        db: Session = factory()
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    return manager()


def _load_actor(db: Session, admin: AdminIdentity) -> User:
    """Re-verify the administrator against the database for this write."""
    require_admin(admin)
    actor = db.get(User, admin.id)
    if (
        actor is None
        or actor.role not in ("admin", "owner")
        or actor.status != "active"
    ):
        raise BAOForbiddenError("admin_required", "Administrator access required")
    return actor


def _record_or_raise(admin: AdminIdentity, proposal_id: str) -> ProposalRecord:
    require_admin(admin)
    record = bao_proposal_registry.get(proposal_id, admin.owner_scope)
    if record is None:
        raise ProposalUnavailableError("Proposal is unavailable or expired")
    return record


# ── Reading current state ────────────────────────────────────────────────────


def _current_product(db: Session, product_id: int) -> tuple[dict[str, Any], datetime]:
    detail = product_admin_service.get_product_detail(db, product_id)
    from app.ai.bao.proposals import product_field_values

    return product_field_values(detail), detail.updated_at


def _current_review(db: Session, review_id: int) -> tuple[dict[str, Any], datetime]:
    from app.ai.bao.proposals import review_field_values

    row = review_admin_service.serialize(
        review_admin_service._load_review(db, review_id)
    )
    return review_field_values(row), row.updated_at


def _reconcile_record(db: Session, record: ProposalRecord) -> _Reconcile:
    classification: dict[str, dict[str, FieldState]] = {}
    current: dict[str, dict[str, Any]] = {}
    for entity, after in record.after.items():
        before = record.before.get(entity, {})
        if entity == "new_product":
            current[entity] = after if record.applied else before
        elif entity.startswith("product:"):
            product_id = int(entity.split(":", 1)[1])
            current[entity], _ = _current_product(db, product_id)
        elif entity.startswith("review:"):
            review_id = int(entity.split(":", 1)[1])
            current[entity], _ = _current_review(db, review_id)
        else:  # pragma: no cover - defensive
            current[entity] = before
        classification[entity] = classify(before, after, current[entity])
    return _Reconcile(classification=classification, current=current)


# ── Public API ───────────────────────────────────────────────────────────────


def proposal_views(
    session_factory: Any, admin: AdminIdentity, proposal_ids: list[str]
) -> ProposalStateResponse:
    """Current state of the visible proposals after a reload or a return to the chat."""
    require_admin(admin)
    views: list[ProposalView] = []
    with _session(session_factory) as db:
        for proposal_id in proposal_ids[:20]:
            record = bao_proposal_registry.get(proposal_id, admin.owner_scope)
            if record is None:
                continue
            with record._lock:
                try:
                    reconcile = _reconcile_record(db, record)
                    state = _state_for(record, reconcile)
                except Exception:
                    views.append(view_of(record, "conflict", note="unavailable"))
                    continue
                views.append(view_of(record, state))
    return ProposalStateResponse(proposals=views)


def apply_transition(
    session_factory: Any,
    admin: AdminIdentity,
    proposal_id: str,
    transition_id: str,
    expected_revision: int,
) -> ProposalTransitionResponse:
    """Apply the stored absolute target (or restore an undone part of it)."""
    return _transition(
        session_factory, admin, proposal_id, transition_id, expected_revision, "apply"
    )


def undo_transition(
    session_factory: Any,
    admin: AdminIdentity,
    proposal_id: str,
    transition_id: str,
    expected_revision: int,
) -> ProposalTransitionResponse:
    """Undo only the values this proposal actually changed."""
    return _transition(
        session_factory, admin, proposal_id, transition_id, expected_revision, "undo"
    )


def discard_proposal(
    session_factory: Any, admin: AdminIdentity, proposal_id: str, expected_revision: int
) -> ProposalTransitionResponse:
    """Drop an unapplied proposal and release its attachments; touches no store data."""
    del session_factory  # no store write happens here
    record = _record_or_raise(admin, proposal_id)
    with record._lock:
        if expected_revision != record.revision:
            raise ProposalRevisionError("Proposal revision changed")
        view = view_of(record, "discarded" if not record.applied else "applied")
        bao_proposal_registry.discard(proposal_id, admin.owner_scope)
        return ProposalTransitionResponse(proposal=view, duplicate=False)


def _transition(
    session_factory: Any,
    admin: AdminIdentity,
    proposal_id: str,
    transition_id: str,
    expected_revision: int,
    action: Literal["apply", "undo"],
) -> ProposalTransitionResponse:
    record = _record_or_raise(admin, proposal_id)
    with record._lock:
        existing = record.transitions.get(transition_id)
        if existing is not None and existing.action == action:
            return ProposalTransitionResponse(proposal=existing.view, duplicate=True)
        if expected_revision != record.revision:
            raise ProposalRevisionError("Proposal revision changed")
        if record.expired(time.monotonic()):
            return ProposalTransitionResponse(
                proposal=view_of(record, "expired", note="expired"), duplicate=False
            )

        with _session(session_factory) as db:
            actor = _load_actor(db, admin)
            try:
                # Material used by this operation is pinned for its whole
                # duration, so expiration cleanup can never invalidate the
                # bytes of an apply or restore that already started.
                with attachment_store.pin(
                    [*record.attachments, *record.recovery_attachments], record.owner
                ):
                    outcome = _execute(db, record, actor, action)
            except ConflictError as error:
                db.rollback()
                outcome = _Outcome(
                    state="conflict",
                    applied_fields=[],
                    applied_count=None,
                    conflict_count=None,
                    note=str(error),
                    invalidated=[],
                )
            except ServiceError as error:
                db.rollback()
                outcome = _Outcome(
                    state="conflict",
                    applied_fields=[],
                    applied_count=None,
                    conflict_count=None,
                    note=getattr(error, "code", None) or "service_error",
                    invalidated=[],
                )

        record.revision += 1
        if outcome.state == "expired":
            # Required attachment material is gone: the proposal is unavailable
            # and cannot offer further transitions. Bound bytes are released now
            # and the record is reclaimed by the registry on the next access.
            record.expires_at = 0.0
            attachment_store.release_proposal(record.proposal_id, record.owner)
            record.attachments.clear()
            record.recovery_attachments.clear()
        else:
            record.extend(time.monotonic(), TTL_SECONDS)
            attachment_store.extend_proposal(
                record.proposal_id, record.owner, record.expires_at
            )
        view = view_of(
            record,
            outcome.state,
            note=outcome.note,
            applied_count=outcome.applied_count,
            conflict_count=outcome.conflict_count,
        )
        record.transitions[transition_id] = TransitionRecord(
            transition_id=transition_id,
            action=action,
            at=time.monotonic(),
            view=view,
            changed_fields=tuple(outcome.applied_fields),
            invalidated=tuple(outcome.invalidated),
        )
        if outcome.state in ("applied", "partial", "undone", "unchanged"):
            record.applied = True
        if outcome.state in ("applied", "conflict", "partial", "expired"):
            record.note = outcome.note
        return ProposalTransitionResponse(
            proposal=view, duplicate=False, invalidated=outcome.invalidated
        )


@dataclass
class _Outcome:
    state: Any
    applied_fields: list[str]
    applied_count: int | None
    conflict_count: int | None
    note: str | None
    invalidated: list[str]


def _state_for(record: ProposalRecord, reconcile: _Reconcile) -> Any:
    return derive_state(record, reconcile.classification)


def _execute(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    operation = record.operation
    if operation == "product.update":
        return _product_fields_transition(db, record, actor, action)
    if operation == "product.bulk":
        return _bulk_transition(db, record, actor, action)
    if operation == "product.create":
        return _create_product_transition(db, record, actor, action)
    if operation == "review.create":
        return _create_review_transition(db, record, actor, action)
    if operation == "review.update":
        return _review_fields_transition(db, record, actor, action)
    if operation in ("gallery.add", "gallery.remove"):
        return _gallery_transition(db, record, actor, action)
    return _Outcome("unavailable", [], None, None, "unsupported_operation", [])


# ── Product fields ───────────────────────────────────────────────────────────


def _product_fields_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    from app.ai.bao.proposals import product_update_model

    entity = next(iter(record.after))
    product_id = int(entity.split(":", 1)[1])
    reconcile = _reconcile_record(db, record)
    classification = reconcile.classification.get(entity, {})
    state = derive_state(record, reconcile.classification)
    if state in ("conflict", "unchanged", "applied") and action == "apply":
        return _Outcome(
            state,
            [],
            None,
            sum(1 for value in classification.values() if value == "third") or None,
            None if state != "conflict" else "conflict",
            [],
        )
    if action == "apply":
        wanted = {key for key, value in classification.items() if value == "source"}
    else:
        applied = set(_applied_fields(record, entity))
        wanted = {
            key
            for key, value in classification.items()
            if value == "target" and key in applied
        }
    if not wanted:
        return _Outcome(
            "undone" if action == "undo" else "applied",
            [],
            None,
            None,
            None,
            [],
        )
    target_values = record.after[entity] if action == "apply" else record.before[entity]
    flat_after = _flatten(target_values)
    subset = {key: flat_after[key] for key in wanted if key in flat_after}
    payload = unflatten_fields(subset)
    model = product_update_model(payload)
    _, version = _current_product(db, product_id)
    detail = product_admin_service.update_product(
        db, actor, product_id, model, expected_updated_at=version
    )
    record.applied_entities.setdefault("product_id", product_id)
    _remember_applied_fields(record, entity, [*wanted])
    new_state = "applied" if action == "apply" else "undone"
    return (
        _Outcome(
            new_state,
            sorted(wanted),
            None,
            None,
            None,
            ["admin_products", f"product:{product_id}", "admin_analytics"],
        )
        if detail is not None
        else _Outcome("conflict", [], None, None, "conflict", [])
    )


def _flatten(values: dict[str, Any]) -> dict[str, Any]:
    from app.ai.bao.proposal_state import flatten_fields

    return flatten_fields(values)


def _applied_fields(record: ProposalRecord, entity: str) -> tuple[str, ...]:
    for transition in reversed(list(record.transitions.values())):
        if transition.action == "apply" and transition.changed_fields:
            return transition.changed_fields
    return ()


def _remember_applied_fields(
    record: ProposalRecord, entity: str, fields: list[str]
) -> None:
    record.payload.setdefault("applied_fields", {})[entity] = fields


# ── Bulk ─────────────────────────────────────────────────────────────────────


def _bulk_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    items: list[dict[str, Any]] = record.payload.get("items", [])
    applied_rows: list[str] = []
    conflicts = 0
    notes: list[str] = []
    for item in items:
        entity = f"product:{item['product_id']}"
        before = record.before.get(entity, {})
        after = record.after.get(entity, {})
        try:
            current, version = _current_product(db, item["product_id"])
        except ServiceError:
            conflicts += 1
            notes.append(f"{item['product_id']}: unavailable")
            continue
        fields = classify(before, after, current)
        if action == "apply":
            wanted = {key for key, value in fields.items() if value == "source"}
            source = after
        else:
            previous = record.payload.get("applied_fields", {}).get(entity, [])
            wanted = {
                key
                for key, value in fields.items()
                if value == "target" and key in previous
            }
            source = before
        if not wanted:
            if all(value == "target" for value in fields.values()):
                applied_rows.append(entity)
            else:
                conflicts += 1
            continue
        subset = {
            key: _flatten(source)[key] for key in wanted if key in _flatten(source)
        }
        model = _bulk_update_model(unflatten_fields(subset))
        try:
            product_admin_service.update_product(
                db, actor, item["product_id"], model, expected_updated_at=version
            )
        except ConflictError:
            db.rollback()
            conflicts += 1
            notes.append(f"{item['product_id']}: conflict")
            continue
        record.payload.setdefault("applied_fields", {})[entity] = sorted(wanted)
        applied_rows.append(entity)
    if conflicts == 0:
        state = "applied" if action == "apply" else "undone"
    elif applied_rows:
        state = "partial"
    else:
        state = "conflict"
    return _Outcome(
        state,
        applied_rows,
        len(applied_rows),
        conflicts or None,
        "; ".join(notes) or None,
        ["admin_products", "admin_analytics"],
    )


def _bulk_update_model(payload: dict[str, Any]) -> AdminProductUpdate:
    from app.ai.bao.proposals import product_update_model

    return product_update_model(payload)


# ── Product creation ─────────────────────────────────────────────────────────


def _create_product_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    product_id = record.applied_entities.get("product_id")
    if action == "apply":
        if product_id is not None:
            try:
                detail = product_admin_service.get_product_detail(db, product_id)
            except ServiceError:
                return _Outcome(
                    "conflict", [], None, None, "created_product_missing", []
                )
            if detail.is_active:
                return _Outcome("applied", [], None, None, None, [])
            product_admin_service.update_product(
                db,
                actor,
                product_id,
                AdminProductUpdate(is_active=True),
                expected_updated_at=detail.updated_at,
            )
            return _Outcome(
                "applied", ["is_active"], None, None, None, [f"product:{product_id}"]
            )
        payload = record.payload
        product_model = AdminProductCreate(**payload["product"])
        uploads = _uploads_from_record(record)
        if len(uploads) != len(record.attachments):
            return _Outcome(
                "expired", [], None, None, "photo_attachment_unavailable", []
            )
        if uploads:
            metadata = FullProductCreateMetadata(
                product=product_model,
                gallery=[
                    DesiredGalleryItem(kind="new", upload_index=index)
                    for index in range(len(uploads))
                ],
            )
            detail = product_admin_service.create_product_full(
                db, actor, metadata, uploads
            )
        else:
            detail = product_admin_service.create_product(db, actor, product_model)
        record.applied_entities["product_id"] = detail.id
        record.applied_entities.setdefault("created_active", detail.is_active)
        record.after["new_product"] = {"is_active": detail.is_active}
        _release_attachments(record)
        return _Outcome(
            "applied",
            ["name", "is_active"],
            None,
            None,
            None,
            ["admin_products", f"product:{detail.id}"],
        )
    # undo of a creation: take the created product off publication
    if product_id is None:
        return _Outcome("conflict", [], None, None, "created_product_missing", [])
    detail = product_admin_service.get_product_detail(db, product_id)
    if not detail.is_active:
        return _Outcome(
            "unchanged",
            [],
            None,
            None,
            "already_inactive",
            [],
        )
    product_admin_service.deactivate_product(db, actor, product_id, detail.updated_at)
    record.after["new_product"] = {"is_active": False}
    return _Outcome(
        "undone", ["is_active"], None, None, None, [f"product:{product_id}"]
    )


def _uploads_from_record(
    record: ProposalRecord, attachment_ids: list[str] | None = None
) -> list[UploadFile]:
    uploads: list[UploadFile] = []
    ids = record.attachments if attachment_ids is None else attachment_ids
    for attachment_id in ids:
        attachment = attachment_store.get(
            attachment_id, record.owner, purpose="publish"
        )
        if attachment is None:
            continue
        uploads.append(
            UploadFile(
                file=io.BytesIO(attachment.data),
                filename=attachment.filename,
                size=attachment.size,
                headers=Headers({"content-type": attachment.media_type}),
            )
        )
    return uploads


def _release_attachments(record: ProposalRecord) -> None:
    """Release publication upload files no longer needed by the proposal.

    Only this proposal's upload files are released; recovery copies for a photo
    removal stay alive until the proposal lifecycle itself ends.
    """
    if not record.attachments:
        return
    for attachment_id in record.attachments:
        attachment_store.release(
            attachment_id, record.owner, proposal_id=record.proposal_id
        )
    record.attachments.clear()


# ── Reviews ──────────────────────────────────────────────────────────────────


def _create_review_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    review_id = record.applied_entities.get("review_id")
    if action == "apply":
        if review_id is not None:
            row = review_admin_service.serialize(
                review_admin_service._load_review(db, review_id)
            )
            if row.is_published:
                return _Outcome("applied", [], None, None, None, [])
            review_admin_service.update_review(
                db,
                actor,
                review_id,
                AdminReviewUpdate(
                    expected_updated_at=row.updated_at, is_published=True
                ),
            )
            return _Outcome(
                "applied", ["is_published"], None, None, None, ["admin_reviews"]
            )
        payload = record.payload
        created = review_admin_service.create_review(
            db,
            actor,
            int(payload["product_id"]),
            AdminReviewCreate(**payload["review"]),
        )
        record.applied_entities["review_id"] = created.id
        return _Outcome(
            "applied",
            ["author_name", "rating", "body"],
            None,
            None,
            None,
            ["admin_reviews", f"product:{created.product_id}"],
        )
    if review_id is None:
        return _Outcome("conflict", [], None, None, "created_review_missing", [])
    row = review_admin_service.serialize(
        review_admin_service._load_review(db, review_id)
    )
    if not row.is_published:
        return _Outcome("unchanged", [], None, None, "already_hidden", [])
    review_admin_service.update_review(
        db,
        actor,
        review_id,
        AdminReviewUpdate(expected_updated_at=row.updated_at, is_published=False),
    )
    return _Outcome("undone", ["is_published"], None, None, None, ["admin_reviews"])


def _review_fields_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    entity = next(iter(record.after))
    review_id = int(entity.split(":", 1)[1])
    reconcile = _reconcile_record(db, record)
    classification = reconcile.classification.get(entity, {})
    state = derive_state(record, reconcile.classification)
    if state in ("conflict", "unchanged", "applied") and action == "apply":
        return _Outcome(
            state, [], None, None, None if state != "conflict" else "conflict", []
        )
    if action == "apply":
        wanted = {key for key, value in classification.items() if value == "source"}
    else:
        previous = record.payload.get("applied_fields", {}).get(entity, [])
        wanted = {
            key
            for key, value in classification.items()
            if value == "target" and key in previous
        }
    if not wanted:
        return _Outcome(
            "undone" if action == "undo" else "applied", [], None, None, None, []
        )
    source = record.after[entity] if action == "apply" else record.before[entity]
    kwargs = {key: source[key] for key in wanted}
    _, version = _current_review(db, review_id)
    review_admin_service.update_review(
        db, actor, review_id, AdminReviewUpdate(expected_updated_at=version, **kwargs)
    )
    record.payload.setdefault("applied_fields", {})[entity] = sorted(wanted)
    return _Outcome(
        "applied" if action == "apply" else "undone",
        sorted(wanted),
        None,
        None,
        None,
        ["admin_reviews", f"review:{review_id}"],
    )


# ── Gallery ──────────────────────────────────────────────────────────────────


def _gallery_transition(
    db: Session, record: ProposalRecord, actor: User, action: Literal["apply", "undo"]
) -> _Outcome:
    product_id = record.target.product_id or 0
    detail = product_admin_service.get_product_detail(db, product_id)
    current_ids = _ordered_ids(detail)
    entity = f"product:{product_id}"
    before_ids = _gallery_ids(record.before.get(entity, {}).get("gallery"))
    after_ids = _gallery_ids(record.after.get(entity, {}).get("gallery"))

    if action == "apply":
        if current_ids != before_ids:
            return _Outcome("conflict", [], None, None, "gallery_changed", [])
        if record.operation == "gallery.add":
            upload_ids = list(record.attachments)
            uploads = _uploads_from_record(record, upload_ids)
            if not upload_ids or len(uploads) != len(upload_ids):
                return _Outcome(
                    "expired", [], None, None, "photo_attachment_unavailable", []
                )
            desired: list[tuple[str, int]] = [
                ("existing", image_id) for image_id in before_ids
            ] + [("new", index) for index in range(len(uploads))]
            outcome = _apply_desired_gallery(
                db, record, actor, detail, desired, uploads
            )
            if outcome.state == "applied":
                # Undo of an addition removes known image ids; the uploaded
                # source bytes are no longer required after a successful apply.
                _release_attachments(record)
            return outcome
        if set(after_ids) - set(current_ids):
            return _Outcome("conflict", [], None, None, "gallery_changed", [])
        desired = [("existing", image_id) for image_id in after_ids]
        outcome = _apply_desired_gallery(db, record, actor, detail, desired, [])
        if outcome.state == "applied":
            # Recovery copies stay for the supported undo; uploads that were not
            # part of this removal are no longer required.
            _release_attachments(record)
        return outcome

    # undo
    if current_ids != after_ids:
        return _Outcome("conflict", [], None, None, "gallery_changed", [])
    if record.operation == "gallery.add":
        desired = [("existing", image_id) for image_id in before_ids]
        return _apply_desired_gallery(
            db, record, actor, detail, desired, [], state="undone"
        )
    # undo of a removal: put every removed photo back at its original position
    recovery_ids = list(record.recovery_attachments)
    uploads = _uploads_from_record(record, recovery_ids)
    if not recovery_ids or len(uploads) != len(recovery_ids):
        return _Outcome("expired", [], None, None, "original_photo_unavailable", [])
    desired = []
    pending = 0
    for image_id in before_ids:
        if image_id in set(current_ids):
            desired.append(("existing", image_id))
        else:
            desired.append(("new", pending))
            pending += 1
    if pending != len(uploads):
        return _Outcome("expired", [], None, None, "original_photo_unavailable", [])
    return _apply_desired_gallery(
        db, record, actor, detail, desired, uploads, state="undone"
    )


def _apply_desired_gallery(
    db: Session,
    record: ProposalRecord,
    actor: User,
    detail: Any,
    desired: list[tuple[str, int]],
    uploads: list[UploadFile],
    *,
    state: str = "applied",
) -> _Outcome:
    """Write the exact desired gallery through the unified product save."""
    gallery = [
        DesiredGalleryItem(kind="existing", image_id=value)
        if kind == "existing"
        else DesiredGalleryItem(kind="new", upload_index=value)
        for kind, value in desired
    ]
    metadata = FullProductUpdateMetadata(
        expected_updated_at=detail.updated_at,
        product=AdminProductUpdate(),
        gallery=gallery,
    )
    updated = product_admin_service.update_product_full(
        db, actor, detail.id, metadata, uploads
    )
    record.after[f"product:{detail.id}"] = {
        "gallery": ("ids", tuple(_ordered_ids(updated)))
    }
    applied = record.payload.setdefault("applied_fields", {})
    applied[f"product:{detail.id}"] = ["gallery"]
    return _Outcome(
        state,
        ["gallery"],
        None,
        None,
        None,
        ["admin_products", f"product:{detail.id}", "admin_analytics"],
    )


def _ordered_ids(detail: Any) -> list[int]:
    return [
        image.id
        for image in sorted(
            detail.images, key=lambda image: (image.sort_order, image.id)
        )
    ]


def _gallery_ids(value: Any) -> list[int]:
    if isinstance(value, tuple) and value and value[0] == "ids":
        return [int(item) for item in value[1]]
    return []


__all__ = [
    "ProposalRevisionError",
    "ProposalUnavailableError",
    "apply_transition",
    "discard_proposal",
    "proposal_views",
    "undo_transition",
]
