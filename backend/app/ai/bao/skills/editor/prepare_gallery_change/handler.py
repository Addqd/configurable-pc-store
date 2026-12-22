"""`prepare_gallery_change` — add attached photographs or remove chosen gallery photos.

Only two gallery operations exist: append files the administrator attached for
publication, and remove specific stored photos. Order is never changed, images are
never generated, retouched or replaced. A removal is prepared only when a bounded
inverse copy of every removed photo could be captured first.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic_ai import RunContext

from app.ai.bao.attachments import (
    AttachmentCapacityError,
    attachment_store,
)
from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.proposal_state import view_of
from app.ai.bao.proposals import (
    ProposalAttachmentUnavailableError,
    ProposalCapacityExceededError,
    register_proposal_with_attachments,
)
from app.ai.bao.references import product_ids_of, reference_registry
from app.ai.bao.schemas import (
    EditResult,
    Evidence,
    ProposalChange,
    ProposalTarget,
    Ref,
    ToolResult,
)
from app.ai.bao.skills.editor.prepare_product_change.handler import publish_attachments
from app.ai.shared.image_input import MAX_IMAGE_BYTES, RequestImage
from app.services import product_admin_service, product_image_service
from app.services.errors import NotFoundError

MAX_IMAGES = 10


def _resolve_image_ids(
    deps: BAODeps, entries: list[str] | None
) -> tuple[list[int], list[str]]:
    ids: list[int] = []
    invalid: list[str] = []
    for entry in entries or []:
        text = str(entry).strip()
        if text.isdigit():
            ids.append(int(text))
            continue
        record = reference_registry.resolve(text, deps.owner_scope)
        payload = getattr(record, "payload", None)
        image_id = None
        if isinstance(payload, dict):
            image_id = payload.get("image_id")
        elif payload is not None:
            image_id = getattr(payload, "image_id", None)
        if isinstance(image_id, int) and image_id > 0:
            ids.append(image_id)
        else:
            invalid.append(text)
    return list(dict.fromkeys(ids)), invalid


def _backup_removed_photos(
    deps: BAODeps, product_id: int, images: list[Any]
) -> tuple[list[str], list[str]]:
    """Capture a bounded inverse copy of every photo that will be removed."""
    attachment_ids: list[str] = []
    failed: list[str] = []
    for image in images:
        filename = str(image.url).rsplit("/", 1)[-1]
        path: Path | None = product_image_service.resolve_media_path(filename)
        if path is None or not path.is_file():
            failed.append(str(image.id))
            continue
        data = path.read_bytes()
        if len(data) > MAX_IMAGE_BYTES:
            failed.append(str(image.id))
            continue
        media_type = (
            "image/png"
            if data[:8] == b"\x89PNG\r\n\x1a\n"
            else "image/webp"
            if data[:4] == b"RIFF" and data[8:12] == b"WEBP"
            else "image/jpeg"
        )
        try:
            stored = attachment_store.put(
                owner=deps.owner_scope,
                purpose="publish",
                image=RequestImage(data=data, media_type=media_type, width=0, height=0),
                filename=Path(filename).name,
            )
        except AttachmentCapacityError:
            # Bounded capacity refusal: no inverse copy, so the removal is not
            # promised as reversible and the result stays a structured refusal.
            failed.append(str(image.id))
            continue
        attachment_ids.append(stored.attachment_id)
        deps.track_attachment(stored.attachment_id)
    return attachment_ids, failed


def prepare_gallery_change(
    ctx: RunContext[BAODeps],
    product_ref: Ref,
    add_photo_refs: list[Ref] | None = None,
    remove_image_refs: list[str] | None = None,
) -> ToolResult[EditResult]:
    """Prepare adding attached photos and/or removing specific existing photos."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.write")
    deps.note_tool_call("prepare_gallery_change")
    record = reference_registry.resolve(product_ref, deps.owner_scope)
    if record is None:
        return ToolResult[EditResult](
            status="unavailable", warnings=["reference_unavailable"]
        )
    ids = product_ids_of(record.payload)
    if not ids:
        return ToolResult[EditResult](
            status="unavailable", warnings=["no_product_reference"]
        )
    product_id = ids[0]

    attachments, missing_attachments = publish_attachments(deps, add_photo_refs)
    if missing_attachments:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs"],
            warnings=["photo_attachment_unavailable: reattach the files"],
        )
    remove_ids, invalid_entries = _resolve_image_ids(deps, remove_image_refs)
    if invalid_entries:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["remove_image_refs"],
            warnings=[f"unknown_image_reference: {invalid_entries}"],
        )
    if not attachments and not remove_ids:
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs", "remove_image_refs"],
            warnings=["no_gallery_changes_requested"],
        )

    with deps.db_session() as db:
        try:
            detail = product_admin_service.get_product_detail(db, product_id)
        except NotFoundError:
            return ToolResult[EditResult](
                status="unavailable", warnings=["product_unavailable"]
            )
        images = sorted(detail.images, key=lambda image: (image.sort_order, image.id))
        current_ids = [image.id for image in images]
        unknown = [image_id for image_id in remove_ids if image_id not in current_ids]
        if unknown:
            return ToolResult[EditResult](
                status="needs_input",
                missing_fields=["remove_image_refs"],
                warnings=[f"not_in_gallery: {unknown}"],
            )
        remaining = [
            image_id for image_id in current_ids if image_id not in set(remove_ids)
        ]
        final_count = len(remaining) + len(attachments)
        if final_count > MAX_IMAGES:
            return ToolResult[EditResult](
                status="needs_input",
                missing_fields=["add_photo_refs"],
                warnings=[
                    f"gallery would contain {final_count} images; limit is {MAX_IMAGES}"
                ],
            )

    backup_ids: list[str] = []
    if remove_ids:
        removal = [image for image in images if image.id in set(remove_ids)]
        backup_ids, failed = _backup_removed_photos(deps, product_id, removal)
        if failed:
            return ToolResult[EditResult](
                status="unavailable",
                warnings=["original_photo_unavailable_for_restore"],
                applied_filters={"image_ids": remove_ids},
            )

    if attachments and not remove_ids:
        operation = "gallery.add"
        after_gallery: tuple[Any, ...] = ("ids", tuple(current_ids))
        changes = [
            ProposalChange(
                field="gallery",
                label="Фотографии",
                before=f"{len(current_ids)} photo(s)",
                after=f"{len(current_ids) + len(attachments)} photo(s)",
            )
        ]
    elif remove_ids and not attachments:
        operation = "gallery.remove"
        after_gallery = ("ids", tuple(remaining))
        changes = [
            ProposalChange(
                field="gallery",
                label="Фотографии",
                before=f"{len(current_ids)} photo(s)",
                after=f"{len(remaining)} photo(s)",
            )
        ]
    else:
        operation = "gallery.remove"
        after_gallery = ("ids", tuple(current_ids))
        changes = [
            ProposalChange(
                field="gallery",
                label="Фотографии",
                before=",".join(str(image_id) for image_id in current_ids),
                after=",".join(str(image_id) for image_id in remaining)
                + (" +" + str(len(attachments)) if attachments else ""),
            )
        ]
    try:
        proposal = register_proposal_with_attachments(
            deps,
            owner=deps.owner_scope,
            operation=operation,
            target=ProposalTarget(
                kind="gallery",
                title=detail.name,
                product_id=product_id,
                product_ids=[product_id],
            ),
            changes=changes,
            payload={"product_id": product_id, "image_ids": remove_ids},
            before={f"product:{product_id}": {"gallery": ("ids", tuple(current_ids))}},
            after={f"product:{product_id}": {"gallery": after_gallery}},
            versions={f"product:{product_id}": detail.updated_at},
            attachments=attachments,
            recovery_attachments=backup_ids,
            image_ids=remove_ids,
        )
    except ProposalAttachmentUnavailableError as error:
        if set(backup_ids) & set(error.rejected):
            return ToolResult[EditResult](
                status="unavailable",
                warnings=["original_photo_unavailable_for_restore"],
                applied_filters={"image_ids": remove_ids},
            )
        return ToolResult[EditResult](
            status="needs_input",
            missing_fields=["add_photo_refs"],
            warnings=["photo_attachment_unavailable: reattach the files"],
        )
    except ProposalCapacityExceededError:
        # Capacity refusal inside an already started stream: report a structured
        # unavailable result instead of changing an HTTP status that is already sent.
        return ToolResult[EditResult](
            status="unavailable",
            warnings=["service_overloaded"],
            applied_filters={"product_id": product_id},
        )
    view = view_of(proposal, "ready")
    ref = reference_registry.register(
        kind="proposal",
        owner=deps.owner_scope,
        payload=view,
        filters={"proposal_id": proposal.proposal_id},
    ).ref
    return ToolResult[EditResult](
        status="ok",
        data=EditResult(
            summary=f"Prepared gallery change for {detail.name}",
            proposal=view,
            proposal_ref=ref,
        ),
        refs=[ref],
        evidence=[Evidence(source="proposal_registry", at=datetime.now(UTC))],
        applied_filters={
            "product_id": product_id,
            "added": len(attachments),
            "removed": remove_ids,
        },
    )


__all__ = ["MAX_IMAGES", "prepare_gallery_change"]
