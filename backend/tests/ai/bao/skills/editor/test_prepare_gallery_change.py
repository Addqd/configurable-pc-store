"""`prepare_gallery_change`: removal needs an inverse copy, foreign photos rejected."""

from __future__ import annotations

from types import SimpleNamespace

from app.ai.bao.attachments import attachment_store
from app.ai.bao.proposals import bao_proposal_registry
from app.ai.bao.references import reference_registry
from app.ai.bao.skills.editor.prepare_gallery_change.handler import (
    prepare_gallery_change,
)
from app.ai.shared.image_input import RequestImage
from app.services import product_admin_service, product_image_service
from tests.ai.bao.fakes import ctx, deps, detail, product_set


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


def test_removing_the_first_photo_keeps_order_and_the_cover_moves(monkeypatch) -> None:
    images = [_image(7, 0), _image(8, 1), _image(9, 2)]
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=images),
    )

    class FakeBackup:
        def is_file(self) -> bool:
            return True

        def read_bytes(self) -> bytes:
            return b"\xff\xd8\xff" + b"1" * 32

    monkeypatch.setattr(
        product_image_service, "resolve_media_path", lambda filename: FakeBackup()
    )
    deps_value = deps()
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["7"]
    )
    assert result.status == "ok"
    proposal = result.data.proposal
    assert proposal.operation == "gallery.remove"
    record = bao_proposal_registry.get(proposal.proposal_id, deps_value.owner_scope)
    assert record is not None
    assert record.before["product:42"]["gallery"] == ("ids", (7, 8, 9))
    assert record.after["product:42"]["gallery"] == ("ids", (8, 9))
    assert record.attachments == []
    assert record.recovery_attachments
    assert record.recovery_attachments[0].startswith("ref_att_")
    stored = attachment_store.get(
        record.recovery_attachments[0], deps_value.owner_scope, purpose="publish"
    )
    assert stored is not None
    assert stored.proposal_id == proposal.proposal_id


def test_photo_of_another_product_is_rejected(monkeypatch) -> None:
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0)]),
    )
    deps_value = deps()
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["999"]
    )
    assert result.status == "needs_input"
    assert result.warnings == ["not_in_gallery: [999]"]


def test_two_additions_beyond_the_limit_require_choice(monkeypatch) -> None:
    images = [_image(image_id, index) for index, image_id in enumerate(range(1, 10))]
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=images),
    )
    deps_value = deps()
    refs = []
    for index in range(2):
        stored = attachment_store.put(
            owner=deps_value.owner_scope,
            purpose="publish",
            image=RequestImage(
                data=b"\xff\xd8\xff" + bytes([index]) * 16,
                media_type="image/jpeg",
                width=8,
                height=8,
            ),
            filename=f"new-{index}.jpg",
        )
        refs.append(stored.attachment_id)
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), add_photo_refs=refs
    )
    assert result.status == "needs_input"
    assert "limit is 10" in result.warnings[0]


def test_missing_original_photo_never_promises_a_restore(monkeypatch) -> None:
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id, images=[_image(7, 0)]),
    )
    monkeypatch.setattr(
        product_image_service, "resolve_media_path", lambda filename: None
    )
    deps_value = deps()
    result = prepare_gallery_change(
        ctx(deps_value), _product_ref(deps_value), remove_image_refs=["7"]
    )
    assert result.status == "unavailable"
    assert result.warnings == ["original_photo_unavailable_for_restore"]
    assert result.data is None
