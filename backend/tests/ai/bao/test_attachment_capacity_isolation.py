"""Attachment capacity: no cross-administrator eviction, explicit refusals.

Deterministic lifecycle tests (no database, no paid provider calls): genuinely
expired entries are still reclaimed, while live files of another administrator,
of a valid proposal, of an operation in progress or of recovery material for
Undo are never silently destroyed.
"""

from __future__ import annotations

import time
from types import SimpleNamespace

import pytest

from app.ai.bao import execution
from app.ai.bao.attachments import (
    AttachmentQuotaExceededError,
    AttachmentStorageFullError,
    AttachmentStore,
    attachment_store,
)
from app.ai.bao.proposals import (
    BAOProposalRegistry,
    ProposalCapacityExceededError,
    bao_proposal_registry,
)
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import ProposalTarget
from app.ai.bao.skills.editor.prepare_gallery_change.handler import (
    prepare_gallery_change,
)
from app.ai.shared.image_input import RequestImage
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


def _request_image(size: int = 32) -> RequestImage:
    return RequestImage(
        data=b"\xff\xd8\xff" + b"p" * size, media_type="image/jpeg", width=8, height=8
    )


def _product_ref(deps_value) -> str:
    return reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    ).ref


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
    state = {"images": [_image(7, 0), _image(8, 1)]}
    captured: dict[str, object] = {}

    def fake_detail(db, product_id):
        return detail(product_id, images=list(state["images"]))

    def fake_update_full(db, actor, product_id, metadata, uploads):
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


def _store_publish(deps_value, *, filename: str = "photo.jpg", size: int = 32) -> str:
    stored = attachment_store.put(
        owner=deps_value.owner_scope,
        purpose="publish",
        image=_request_image(size),
        filename=filename,
    )
    deps_value.track_attachment(stored.attachment_id)
    return stored.attachment_id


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


# ── Store capacity policy ────────────────────────────────────────────────────


def test_owner_quota_refusal_keeps_existing_files_of_both_administrators() -> None:
    store = AttachmentStore(max_owner_bytes=100, max_process_bytes=10_000)
    first = store.put(
        owner="admin:7", purpose="publish", image=_request_image(40), filename="a.jpg"
    )
    other = store.put(
        owner="admin:8", purpose="publish", image=_request_image(20), filename="b.jpg"
    )

    with pytest.raises(AttachmentQuotaExceededError) as error:
        store.put(
            owner="admin:7",
            purpose="publish",
            image=_request_image(80),
            filename="c.jpg",
        )
    assert error.value.status_code == 429
    assert error.value.code == "ai_attachment_quota_exceeded"
    # Nothing was modified: neither the requesting owner's nor another
    # administrator's live attachment.
    assert store.get(first.attachment_id, "admin:7") is not None
    assert store.get(other.attachment_id, "admin:8") is not None
    assert store.bytes_used("admin:7") == len(_request_image(40).data)
    # The other administrator still has independent quota available.
    assert store.put(
        owner="admin:8", purpose="publish", image=_request_image(20), filename="d.jpg"
    )


def test_process_byte_capacity_refusal_never_evicts_another_administrator() -> None:
    store = AttachmentStore(max_process_bytes=100, max_owner_bytes=1000)
    existing = store.put(
        owner="admin:7", purpose="publish", image=_request_image(40), filename="a.jpg"
    )

    with pytest.raises(AttachmentStorageFullError) as error:
        store.put(
            owner="admin:8",
            purpose="publish",
            image=_request_image(80),
            filename="b.jpg",
        )
    assert error.value.status_code == 503
    assert error.value.code == "ai_attachment_capacity_exhausted"
    assert store.get(existing.attachment_id, "admin:7") is not None
    assert store.bytes_used("admin:7") == len(_request_image(40).data)


def test_entry_limit_refusal_keeps_proposal_owned_material() -> None:
    store = AttachmentStore(max_entries=2)
    first = store.put(
        owner="admin:7", purpose="publish", image=_request_image(16), filename="a.jpg"
    )
    second = store.put(
        owner="admin:8", purpose="publish", image=_request_image(16), filename="b.jpg"
    )
    claimed, rejected = store.claim_for_proposal(
        [second.attachment_id],
        "admin:8",
        proposal_id="bao_proposal_1",
        expires_at=time.monotonic() + 600,
    )
    assert claimed == [second.attachment_id]
    assert rejected == []

    with pytest.raises(AttachmentStorageFullError):
        store.put(
            owner="admin:7",
            purpose="publish",
            image=_request_image(16),
            filename="c.jpg",
        )
    # Both the request-owned file of one administrator and the proposal-owned
    # file of the other are still available.
    assert store.get(first.attachment_id, "admin:7") is not None
    assert store.get(second.attachment_id, "admin:8") is not None


def test_expired_entries_are_reclaimed_before_capacity_is_refused() -> None:
    store = AttachmentStore(max_entries=1)
    stale = store.put(
        owner="admin:7", purpose="publish", image=_request_image(16), filename="a.jpg"
    )
    stale.expires_at = time.monotonic() - 1
    fresh = store.put(
        owner="admin:8", purpose="publish", image=_request_image(16), filename="b.jpg"
    )
    assert store.get(stale.attachment_id, "admin:7") is None
    assert store.get(fresh.attachment_id, "admin:8") is not None
    assert store.size() == 1


def test_pinned_material_is_not_reclaimed_by_expiration_cleanup() -> None:
    store = AttachmentStore()
    stored = store.put(
        owner="admin:7", purpose="publish", image=_request_image(16), filename="a.jpg"
    )
    stored.expires_at = time.monotonic() - 1
    with store.pin([stored.attachment_id], "admin:7"):
        # An operation in progress keeps its material even past the TTL.
        assert store.cleanup() == 0
        assert store.get(stored.attachment_id, "admin:7") is not None
    assert store.cleanup() == 1
    assert store.get(stored.attachment_id, "admin:7") is None


def test_claim_is_all_or_nothing_and_keeps_request_ownership_on_refusal() -> None:
    store = AttachmentStore()
    first = store.put(
        owner="admin:7", purpose="publish", image=_request_image(16), filename="a.jpg"
    )
    claimed, rejected = store.claim_for_proposal(
        [first.attachment_id, "ref_att_missing"],
        "admin:7",
        proposal_id="bao_proposal_1",
        expires_at=time.monotonic() + 600,
    )
    assert claimed == []
    assert rejected == ["ref_att_missing"]
    stored = store.get(first.attachment_id, "admin:7")
    assert stored is not None
    assert stored.proposal_id is None
    # Still request-owned: normal cleanup releases it.
    assert store.release_unowned(first.attachment_id, "admin:7") is True


# ── Proposal registry capacity ───────────────────────────────────────────────


def test_full_proposal_registry_refuses_registration_keeping_valid_proposals(
    monkeypatch, gallery_admin
) -> None:
    registry = BAOProposalRegistry(max_entries=1)
    monkeypatch.setattr("app.ai.bao.proposals.bao_proposal_registry", registry)
    monkeypatch.setattr("app.ai.bao.execution.bao_proposal_registry", registry)

    deps_value = deps()
    first_id = _store_publish(deps_value, filename="first.jpg")
    first = _register_gallery_add(deps_value, monkeypatch, first_id)
    assert registry.size() == 1

    second_id = _store_publish(deps_value, filename="second.jpg")
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), add_photo_refs=[second_id]
    )
    assert result.status == "unavailable"
    assert result.warnings == ["service_overloaded"]
    assert registry.rejected == 1
    # The valid existing proposal and its material survive and stay applicable.
    assert registry.get(first.proposal_id, deps_value.owner_scope) is not None
    assert attachment_store.get(first_id, deps_value.owner_scope) is not None
    assert attachment_store.get(second_id, deps_value.owner_scope) is not None

    gallery_admin.captured["return_images"] = [
        _image(7, 0),
        _image(8, 1),
        _image(9, 2),
    ]
    applied = execution.apply_transition(
        RecordingSessionFactory(), admin(), first.proposal_id, "tr-apply-0001", 1
    )
    assert applied.proposal.state == "applied"
    assert gallery_admin.captured["uploads"] == [("first.jpg", _request_image(32).data)]


def test_expired_proposal_is_reclaimed_before_registry_capacity_refusal(
    monkeypatch, gallery_admin
) -> None:
    registry = BAOProposalRegistry(max_entries=1, ttl_seconds=60.0)
    monkeypatch.setattr("app.ai.bao.proposals.bao_proposal_registry", registry)
    deps_value = deps()
    first_id = _store_publish(deps_value, filename="first.jpg")
    first = _register_gallery_add(deps_value, monkeypatch, first_id)
    record = registry.peek(first.proposal_id, deps_value.owner_scope)
    assert record is not None
    record.expires_at = time.monotonic() - 1

    second_id = _store_publish(deps_value, filename="second.jpg")
    second = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), add_photo_refs=[second_id]
    )
    assert second.status == "ok"
    assert registry.expired_reclaimed == 1
    # The expired proposal released only its own attachment.
    assert attachment_store.get(first_id, deps_value.owner_scope) is None
    assert attachment_store.get(second_id, deps_value.owner_scope) is not None


def test_registry_capacity_error_is_a_typed_domain_error() -> None:
    registry = BAOProposalRegistry(max_entries=1)
    registry.create(
        owner="admin:7",
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={},
        after={},
    )
    with pytest.raises(ProposalCapacityExceededError) as error:
        registry.create(
            owner="admin:8",
            operation="product.update",
            target=ProposalTarget(kind="product", title="SSD", product_id=42),
            changes=[],
            payload={"product_id": 42},
            before={},
            after={},
        )
    assert error.value.status_code == 503
    assert error.value.code == "ai_proposal_capacity_exhausted"


def test_recovery_material_survives_a_rejected_upload_and_supports_undo(
    monkeypatch, gallery_admin
) -> None:
    photo_bytes = b"\xff\xd8\xff" + b"r" * 48
    monkeypatch.setattr(
        product_image_service,
        "resolve_media_path",
        lambda filename: _FakeBackup(photo_bytes),
    )
    deps_value = deps()
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["7"]
    )
    assert result.status == "ok"
    proposal = result.data.proposal
    record = bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)
    assert record is not None
    recovery_id = record.recovery_attachments[0]

    # A new upload that cannot fit must not evict the undo material.
    monkeypatch.setattr(attachment_store, "_max_owner_bytes", 8)
    with pytest.raises(AttachmentQuotaExceededError):
        attachment_store.put(
            owner=deps_value.owner_scope,
            purpose="publish",
            image=_request_image(64),
            filename="extra.jpg",
        )
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is not None

    gallery_admin.captured["return_images"] = [_image(8, 0)]
    applied = execution.apply_transition(
        RecordingSessionFactory(), admin(), proposal.proposal_id, "tr-remove-01", 1
    )
    assert applied.proposal.state == "applied"

    gallery_admin.captured["return_images"] = [_image(9, 0), _image(8, 1)]
    undone = execution.undo_transition(
        RecordingSessionFactory(),
        admin(),
        proposal.proposal_id,
        "tr-undo-01",
        applied.proposal.revision,
    )
    assert undone.proposal.state == "undone"
    assert gallery_admin.captured["uploads"] == [("7.jpg", photo_bytes)]
    assert attachment_store.get(recovery_id, deps_value.owner_scope) is not None


def test_gallery_removal_reports_structured_refusal_when_capacity_is_exhausted(
    monkeypatch, gallery_admin
) -> None:
    photo_bytes = b"\xff\xd8\xff" + b"r" * 48
    monkeypatch.setattr(
        product_image_service,
        "resolve_media_path",
        lambda filename: _FakeBackup(photo_bytes),
    )
    monkeypatch.setattr(attachment_store, "_max_owner_bytes", 8)
    deps_value = deps()
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["7"]
    )
    assert result.status == "unavailable"
    assert result.warnings == ["original_photo_unavailable_for_restore"]
    assert bao_proposal_registry.size() == 0
