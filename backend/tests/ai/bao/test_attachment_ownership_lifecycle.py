"""BAO attachment ownership: request-scoped search vs proposal-owned publication.

Deterministic lifecycle tests (no database, no paid provider calls): a registered
proposal keeps its publication and recovery files after the chat stream ends,
while search and unused request files are released promptly.
"""

from __future__ import annotations

import asyncio
import io
import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic_ai.models.test import TestModel

from app.ai.bao import execution
from app.ai.bao.attachments import attachment_store
from app.ai.bao.dependencies import get_bao_session_factory
from app.ai.bao.orchestrator import build_agent_suite
from app.ai.bao.proposals import (
    BAOProposalRegistry,
    bao_proposal_registry,
)
from app.ai.bao.references import reference_registry
from app.ai.bao.skills.editor.prepare_gallery_change.handler import (
    prepare_gallery_change,
)
from app.ai.shared.image_input import RequestImage
from app.api.admin.ai import ADMIN_AI_BINARY_CONTENT_TYPE, _with_stream_lifecycle
from app.api.deps import get_current_admin
from app.main import app
from app.services import product_admin_service, product_image_service
from tests.ai.bao.fakes import (
    RecordingSessionFactory,
    admin,
    ctx,
    deps,
    detail,
    product_set,
)


@pytest.fixture(autouse=True)
def _clean_registries():
    attachment_store.reset()
    bao_proposal_registry.reset()
    reference_registry.reset()
    yield
    attachment_store.reset()
    bao_proposal_registry.reset()
    reference_registry.reset()


def _image(image_id: int, order: int) -> SimpleNamespace:
    return SimpleNamespace(
        id=image_id,
        url=f"/media/{image_id}.jpg",
        alt_text=None,
        sort_order=order,
        is_cover=order == 0,
    )


def _product_ref(deps_value) -> str:
    return reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    ).ref


def _store_publish(deps_value, *, filename="new-photo.jpg", data=None) -> str:
    stored = attachment_store.put(
        owner=deps_value.owner_scope,
        purpose="publish",
        image=RequestImage(
            data=data or (b"\xff\xd8\xff" + b"p" * 32),
            media_type="image/jpeg",
            width=8,
            height=8,
        ),
        filename=filename,
    )
    deps_value.track_attachment(stored.attachment_id)
    return stored.attachment_id


def _store_search(deps_value) -> str:
    stored = attachment_store.put(
        owner=deps_value.owner_scope,
        purpose="search",
        image=RequestImage(
            data=b"\xff\xd8\xff" + b"s" * 32,
            media_type="image/jpeg",
            width=8,
            height=8,
        ),
        filename="search-photo.jpg",
    )
    deps_value.track_attachment(stored.attachment_id)
    return stored.attachment_id


class _FakeBackup:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def is_file(self) -> bool:
        return True

    def read_bytes(self) -> bytes:
        return self._data


class _FakeActor:
    id = 7
    role = "admin"
    status = "active"


@pytest.fixture()
def gallery_admin(monkeypatch):
    state = {"images": [_image(7, 0), _image(8, 1), _image(9, 2)]}
    captured: dict[str, object] = {}

    def fake_detail(db, product_id):
        return detail(product_id, images=list(state["images"]))

    def fake_update_full(db, actor, product_id, metadata, uploads):
        captured["gallery"] = [
            (item.kind, item.image_id, item.upload_index) for item in metadata.gallery
        ]
        captured["uploads"] = [
            (upload.filename, upload.file.read()) for upload in uploads
        ]
        returning = captured.get("return_images")
        if returning is not None:
            state["images"] = list(returning)
        return detail(product_id, images=list(state["images"]))

    monkeypatch.setattr(
        execution.product_admin_service, "get_product_detail", fake_detail
    )
    monkeypatch.setattr(
        execution.product_admin_service, "update_product_full", fake_update_full
    )
    monkeypatch.setattr(execution, "_load_actor", lambda db, actor: _FakeActor())
    monkeypatch.setattr(product_admin_service, "get_product_detail", fake_detail)
    return SimpleNamespace(state=state, captured=captured)


def _register_gallery_remove(deps_value, monkeypatch):
    photo_bytes = b"\xff\xd8\xff" + b"r" * 48
    monkeypatch.setattr(
        product_image_service,
        "resolve_media_path",
        lambda filename: _FakeBackup(photo_bytes),
    )
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["7"]
    )
    assert result.status == "ok"
    return result.data.proposal, photo_bytes


def _register_gallery_add(deps_value, monkeypatch, attachment_id: str):
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0), _image(8, 1)]),
    )
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), add_photo_refs=[attachment_id]
    )
    assert result.status == "ok"
    return result.data.proposal


def test_registered_publication_attachment_survives_cleanup_and_apply(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    stored_bytes = attachment_store.get(
        attachment_id, deps_value.owner_scope, purpose="publish"
    ).data
    proposal = _register_gallery_add(deps_value, monkeypatch, attachment_id)

    # Ownership transferred to the proposal: request cleanup no longer owns it.
    assert attachment_id not in deps_value.owned_attachments
    stored = attachment_store.get(
        attachment_id, deps_value.owner_scope, purpose="publish"
    )
    assert stored is not None
    assert stored.proposal_id == proposal.proposal_id

    # The chat response has finished and its stream cleanup ran.
    deps_value.release_attachments()
    assert (
        attachment_store.get(attachment_id, deps_value.owner_scope, purpose="publish")
        is not None
    )

    gallery_admin.captured["return_images"] = [_image(7, 0), _image(8, 1), _image(9, 2)]
    applied = execution.apply_transition(
        RecordingSessionFactory(),
        admin(),
        proposal.proposal_id,
        "tr-apply-0001",
        1,
    )
    assert applied.proposal.state == "applied"
    assert gallery_admin.captured["uploads"] == [("new-photo.jpg", stored_bytes)]
    # After a successful addition the source bytes are no longer required:
    # undo removes the known image ids.
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None


def test_registered_publication_attachment_survives_stream_lifecycle(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    registered_id = _store_publish(deps_value, filename="kept.jpg")
    unused_id = _store_publish(deps_value, filename="unused.jpg")
    proposal = _register_gallery_add(deps_value, monkeypatch, registered_id)
    assert unused_id in deps_value.owned_attachments

    async def body():
        yield b"data: frame\n\n"

    response = SimpleNamespace(body_iterator=body())
    response = _with_stream_lifecycle(
        response, deps_value, "run_stream", on_close=deps_value.release_attachments
    )

    async def consume():
        chunks = []
        async for chunk in response.body_iterator:
            chunks.append(chunk)
        return chunks

    chunks = asyncio.run(consume())
    assert chunks == [b"data: frame\n\n"]
    assert attachment_store.get(registered_id, deps_value.owner_scope) is not None
    assert attachment_store.get(unused_id, deps_value.owner_scope) is None
    assert deps_value.owned_attachments == []
    assert bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)


def test_search_attachment_releases_promptly_without_touching_proposal_files(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    publish_id = _store_publish(deps_value)
    search_id = _store_search(deps_value)
    _register_gallery_add(deps_value, monkeypatch, publish_id)

    assert deps_value.release_search_attachments() == 1
    assert attachment_store.get(search_id, deps_value.owner_scope) is None
    assert attachment_store.get(publish_id, deps_value.owner_scope) is not None

    # Cancellation/stream cleanup releases only request-owned files.
    remaining_search = _store_search(deps_value)
    deps_value.release_attachments()
    assert attachment_store.get(remaining_search, deps_value.owner_scope) is None
    assert attachment_store.get(publish_id, deps_value.owner_scope) is not None


def test_unregistered_publication_attachment_is_released() -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is not None
    deps_value.release_attachments()
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None
    assert deps_value.owned_attachments == []


def test_transfer_failure_discards_registration_and_request_cleanup_releases_files(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    monkeypatch.setattr(
        attachment_store,
        "claim_for_proposal",
        lambda *args, **kwargs: ([], [attachment_id]),
    )
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0)]),
    )
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), add_photo_refs=[attachment_id]
    )
    assert result.status == "needs_input"
    assert result.warnings == ["photo_attachment_unavailable: reattach the files"]
    assert bao_proposal_registry.size() == 0
    assert attachment_id in deps_value.owned_attachments

    deps_value.release_attachments()
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None


def test_registration_exception_keeps_files_request_owned_for_cleanup(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0)]),
    )

    def fail_create(*args, **kwargs):
        raise RuntimeError("registry failure")

    monkeypatch.setattr(bao_proposal_registry, "create", fail_create)
    with pytest.raises(RuntimeError):
        prepare_gallery_change(
            ctx(deps_value), _product_ref(deps_value), add_photo_refs=[attachment_id]
        )
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is not None
    deps_value.release_attachments()
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None


def test_discard_releases_proposal_owned_attachment(monkeypatch, gallery_admin) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    proposal = _register_gallery_add(deps_value, monkeypatch, attachment_id)
    deps_value.release_attachments()
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is not None

    discarded = execution.discard_proposal(
        RecordingSessionFactory(), admin(), proposal.proposal_id, 1
    )
    assert discarded.proposal.state == "discarded"
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None


def test_expiration_releases_proposal_owned_attachments(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    proposal = _register_gallery_add(deps_value, monkeypatch, attachment_id)
    record = bao_proposal_registry.peek(proposal.proposal_id, deps_value.owner_scope)
    assert record is not None
    record.expires_at = time.monotonic() - 1
    assert bao_proposal_registry.cleanup() == 1
    assert bao_proposal_registry.expired_reclaimed == 1
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None


def test_full_proposal_registry_rejects_instead_of_evicting_valid_proposals(
    monkeypatch, gallery_admin
) -> None:
    """A newer upload must never destroy another valid proposal's material."""
    registry = BAOProposalRegistry(max_entries=1)
    monkeypatch.setattr("app.ai.bao.proposals.bao_proposal_registry", registry)
    first_deps = deps(identity=admin())
    first_id = _store_publish(first_deps, filename="first.jpg")
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0)]),
    )
    first = prepare_gallery_change(
        ctx(first_deps), _product_ref(first_deps), add_photo_refs=[first_id]
    )
    assert first.status == "ok"
    second_id = _store_publish(first_deps, filename="second.jpg")
    second = prepare_gallery_change(
        ctx(first_deps), _product_ref(first_deps), add_photo_refs=[second_id]
    )
    # The registration is refused with a typed capacity result: the existing
    # proposal stays valid, applicable and keeps its attachment bytes.
    assert second.status == "unavailable"
    assert second.warnings == ["service_overloaded"]
    assert registry.rejected == 1
    assert registry.size() == 1
    assert (
        registry.get(first.data.proposal.proposal_id, first_deps.owner_scope)
        is not None
    )
    assert attachment_store.get(first_id, first_deps.owner_scope) is not None
    assert attachment_store.get(second_id, first_deps.owner_scope) is not None


def test_recovery_photo_survives_apply_and_supports_undo(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    proposal, photo_bytes = _register_gallery_remove(deps_value, monkeypatch)
    record = bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)
    assert record is not None
    recovery_id = record.recovery_attachments[0]
    assert record.attachments == []
    assert recovery_id not in deps_value.owned_attachments

    # Stream completion must not remove the only recovery copy.
    deps_value.release_attachments()
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is not None

    gallery_admin.captured["return_images"] = [_image(8, 0), _image(9, 1)]
    applied = execution.apply_transition(
        RecordingSessionFactory(), admin(), proposal.proposal_id, "tr-remove-01", 1
    )
    assert applied.proposal.state == "applied"
    assert gallery_admin.captured["uploads"] == []
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is not None

    restored_images = [_image(10, 0), _image(8, 1), _image(9, 2)]
    gallery_admin.captured["return_images"] = restored_images
    undone = execution.undo_transition(
        RecordingSessionFactory(),
        admin(),
        proposal.proposal_id,
        "tr-undo-01",
        applied.proposal.revision,
    )
    assert undone.proposal.state == "undone"
    assert gallery_admin.captured["uploads"] == [("7.jpg", photo_bytes)]
    assert gallery_admin.captured["gallery"] == [
        ("new", None, 0),
        ("existing", 8, None),
        ("existing", 9, None),
    ]
    # The proposal still allows re-apply, so the inverse material stays available.
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is not None
    execution.discard_proposal(
        RecordingSessionFactory(),
        admin(),
        proposal.proposal_id,
        undone.proposal.revision,
    )
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is None


def test_missing_recovery_material_reports_accurate_unavailable_state(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    proposal, _ = _register_gallery_remove(deps_value, monkeypatch)
    record = bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)
    assert record is not None
    recovery_id = record.recovery_attachments[0]

    gallery_admin.captured["return_images"] = [_image(8, 0), _image(9, 1)]
    applied = execution.apply_transition(
        RecordingSessionFactory(), admin(), proposal.proposal_id, "tr-remove-02", 1
    )
    assert applied.proposal.state == "applied"
    # Simulate eviction/expiration of the recovery copy before undo.
    attachment_store.release(recovery_id, deps_value.owner_scope)
    undone = execution.undo_transition(
        RecordingSessionFactory(),
        admin(),
        proposal.proposal_id,
        "tr-undo-02",
        applied.proposal.revision,
    )
    assert undone.proposal.state == "expired"
    assert undone.proposal.note == "original_photo_unavailable"
    assert undone.proposal.allowed_actions == []


def test_missing_publication_upload_reports_unavailable_on_apply(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    proposal = _register_gallery_add(deps_value, monkeypatch, attachment_id)
    attachment_store.release(attachment_id, deps_value.owner_scope)
    result = execution.apply_transition(
        RecordingSessionFactory(), admin(), proposal.proposal_id, "tr-add-missing", 1
    )
    assert result.proposal.state == "expired"
    assert result.proposal.note == "photo_attachment_unavailable"


def test_another_administrator_cannot_retrieve_attachment_or_proposal(
    monkeypatch, gallery_admin
) -> None:
    owner_deps = deps(identity=admin(7))
    attachment_id = _store_publish(owner_deps)
    proposal = _register_gallery_add(owner_deps, monkeypatch, attachment_id)
    other = admin(8)
    assert (
        attachment_store.get(attachment_id, other.owner_scope, purpose="publish")
        is None
    )
    assert bao_proposal_registry.get(proposal.proposal_id, other.owner_scope) is None
    claimed, rejected = other_deps_transfer(other, attachment_id, proposal.proposal_id)
    assert claimed == []
    assert rejected == [attachment_id]
    with pytest.raises(execution.ProposalUnavailableError):
        execution.apply_transition(
            RecordingSessionFactory(), other, proposal.proposal_id, "tr-foreign-1", 1
        )
    assert attachment_store.get(attachment_id, owner_deps.owner_scope) is not None


def other_deps_transfer(identity, attachment_id: str, proposal_id: str):
    foreign_deps = deps(identity=identity)
    return foreign_deps.transfer_attachment_ownership(
        [attachment_id],
        proposal_id=proposal_id,
        proposal_expires_at=time.monotonic() + 60,
    )


def test_owner_wide_cleanup_releases_bound_attachments(
    monkeypatch, gallery_admin
) -> None:
    deps_value = deps()
    attachment_id = _store_publish(deps_value)
    proposal = _register_gallery_add(deps_value, monkeypatch, attachment_id)
    assert bao_proposal_registry.discard_owner(deps_value.owner_scope) == 1
    assert attachment_store.get(attachment_id, deps_value.owner_scope) is None
    assert (
        bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope) is None
    )


def _png_bytes() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (16, 16), (10, 20, 30)).save(buffer, format="PNG")
    return buffer.getvalue()


def test_http_chat_releases_unregistered_publish_attachment(monkeypatch) -> None:
    def _admin_user():
        return SimpleNamespace(
            id=7, role="admin", status="active", display_name="Admin"
        )

    suite = build_agent_suite(TestModel(custom_output_text="Готово.", call_tools=[]))
    monkeypatch.setattr("app.api.admin.ai.get_bao_agent_suite", lambda: suite)
    app.dependency_overrides[get_current_admin] = _admin_user
    app.dependency_overrides[get_bao_session_factory] = RecordingSessionFactory
    try:
        client = TestClient(app)
        image_bytes = _png_bytes()
        metadata = {
            "threadId": "thread_publish",
            "runId": "run_publish",
            "state": {},
            "messages": [{"id": "m1", "role": "user", "content": "Проверка"}],
            "tools": [],
            "context": [],
            "forwardedProps": {
                "context": {"page": "/admin/products"},
                "locale": "ru",
                "purpose": "publish",
            },
            "files": [{"filename": "photo.png", "size": len(image_bytes)}],
        }
        metadata_bytes = json.dumps(metadata).encode("utf-8")
        frame = len(metadata_bytes).to_bytes(4, "big") + metadata_bytes + image_bytes
        response = client.post(
            "/api/v1/admin/ai/chat",
            content=frame,
            headers={
                "content-type": ADMIN_AI_BINARY_CONTENT_TYPE,
                "accept": "text/event-stream",
            },
        )
        assert response.status_code == 200
        assert "RUN_ERROR" not in response.text
    finally:
        app.dependency_overrides.pop(get_current_admin, None)
        app.dependency_overrides.pop(get_bao_session_factory, None)
    # No proposal was registered, so the request-owned publication file is gone
    # after the response stream finished.
    assert attachment_store.size() == 0
