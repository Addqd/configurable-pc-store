"""`identify_admin_product_by_image`: file released on every path, nothing published."""

from __future__ import annotations

import asyncio

from app.ai.bao.attachments import attachment_store
from app.ai.bao.skills.search.identify_admin_product_by_image import handler as module
from app.ai.bao.skills.search.identify_admin_product_by_image.handler import (
    identify_admin_product_by_image,
)
from app.ai.shared.image_input import RequestImage
from app.services import product_admin_service
from tests.ai.bao.fakes import ctx, deps, summary


def _store_image(deps_value) -> str:
    stored = attachment_store.put(
        owner=deps_value.owner_scope,
        purpose="search",
        image=RequestImage(
            data=b"\xff\xd8\xff" + b"0" * 64, media_type="image/jpeg", width=8, height=8
        ),
        filename="photo.jpg",
    )
    return stored.attachment_id


def test_similar_revisions_require_a_choice_and_the_file_is_released(
    monkeypatch,
) -> None:
    deps_value = deps()

    class FakeResult:
        output = module._VisualClues(
            brand="Samsung",
            model="990 PRO",
            product_kind="SSD",
            markings=["990 PRO"],
            features=["M.2"],
            confidence="high",
        )

    class FakeAgent:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def run(self, content, timeout=None):
            return FakeResult()

    monkeypatch.setattr(module, "Agent", FakeAgent)
    monkeypatch.setattr(module, "get_deepseek_model", lambda: object())
    monkeypatch.setattr(
        product_admin_service,
        "list_products",
        lambda db, **kwargs: type(
            "Page",
            (),
            {
                "items": [
                    summary(42, name="SSD Samsung 990 PRO 1 ТБ"),
                    summary(43, name="SSD Samsung 990 PRO 2 ТБ"),
                ],
                "total": 2,
                "page": 1,
                "page_size": 5,
                "total_pages": 1,
            },
        )(),
    )
    ref = _store_image(deps_value)
    result = asyncio.run(identify_admin_product_by_image(ctx(deps_value), ref))
    assert result.status == "needs_choice"
    assert result.data.match_kind == "candidate"
    assert len(result.data.candidates) == 2
    # Released after recognition: the photo cannot be attached to a gallery later.
    assert attachment_store.get(ref, deps_value.owner_scope) is None


def test_failed_recognition_is_reported_and_the_file_is_released(monkeypatch) -> None:
    deps_value = deps()

    class FailingAgent:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def run(self, content, timeout=None):
            raise RuntimeError("provider down")

    monkeypatch.setattr(module, "Agent", FailingAgent)
    monkeypatch.setattr(module, "get_deepseek_model", lambda: object())
    before = attachment_store.bytes_used(deps_value.owner_scope)
    ref = _store_image(deps_value)
    result = asyncio.run(identify_admin_product_by_image(ctx(deps_value), ref))
    assert result.status == "unavailable"
    assert result.warnings == ["recognition_failed"]
    assert attachment_store.get(ref, deps_value.owner_scope) is None
    assert attachment_store.bytes_used(deps_value.owner_scope) == before


def test_missing_or_foreign_image_reference_is_unavailable() -> None:
    deps_value = deps()
    result = asyncio.run(
        identify_admin_product_by_image(ctx(deps_value), "ref_att_missing")
    )
    assert result.status == "unavailable"
    assert result.warnings == ["image_unavailable"]
