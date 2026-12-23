"""`identify_admin_product_by_image`: file released on every path, nothing published.

The catalog lookup is blocking SQLAlchemy work, so it must run in a worker thread
with its own short-lived session and must never occupy the event loop.
"""

from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

import pytest

from app.ai.bao.attachments import attachment_store
from app.ai.bao.skills.search.identify_admin_product_by_image import handler as module
from app.ai.bao.skills.search.identify_admin_product_by_image.handler import (
    identify_admin_product_by_image,
)
from app.ai.shared.image_input import RequestImage
from app.services import product_admin_service
from tests.ai.bao.fakes import RecordingSessionFactory, ctx, deps, summary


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


def _clues(**overrides: object) -> module._VisualClues:
    base: dict[str, object] = {
        "brand": "Samsung",
        "model": "990 PRO",
        "product_kind": "SSD",
        "markings": ["990 PRO"],
        "features": ["M.2"],
        "confidence": "high",
    }
    base.update(overrides)
    return module._VisualClues(**base)  # type: ignore[arg-type]


def _install_fake_vision(monkeypatch, clues: module._VisualClues) -> None:
    class FakeResult:
        output = clues

    class FakeAgent:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def run(self, content, timeout=None):
            return FakeResult()

    monkeypatch.setattr(module, "Agent", FakeAgent)
    monkeypatch.setattr(module, "get_deepseek_model", lambda: object())


def _page(items: list) -> object:
    return SimpleNamespace(
        items=items, total=len(items), page=1, page_size=5, total_pages=1
    )


def test_blocking_catalog_lookup_does_not_block_the_event_loop(monkeypatch) -> None:
    _install_fake_vision(monkeypatch, _clues())
    deps_value = deps()
    lookup_started = threading.Event()
    lookup_release = threading.Event()
    progress = {"ticks": 0}

    def blocking_list_products(db, **kwargs):
        lookup_started.set()
        # The independent asyncio task below is the only thing that can release
        # this wait. If the lookup ran on the event-loop thread it would block
        # the loop and this wait would expire.
        assert lookup_release.wait(5.0), "the event loop was blocked by the lookup"
        return _page([summary(42, name="SSD Samsung 990 PRO 1 ТБ")])

    monkeypatch.setattr(product_admin_service, "list_products", blocking_list_products)
    ref = _store_image(deps_value)

    async def scenario() -> object:
        async def independent_task() -> int:
            while not lookup_started.is_set():
                await asyncio.sleep(0.001)
            progress["ticks"] += 1
            lookup_release.set()
            return progress["ticks"]

        return await asyncio.gather(
            identify_admin_product_by_image(ctx(deps_value), ref),
            independent_task(),
        )

    result, ticks = asyncio.run(scenario())
    assert ticks == 1
    assert result.status == "ok"
    assert result.data.match_kind == "exact"
    assert attachment_store.get(ref, deps_value.owner_scope) is None


def test_lookup_session_is_created_and_closed_in_the_worker_thread(
    monkeypatch,
) -> None:
    _install_fake_vision(monkeypatch, _clues())
    factory = RecordingSessionFactory()
    deps_value = deps(session_factory=factory)
    threads: dict[str, int] = {}

    def list_products(db, **kwargs):
        threads["lookup"] = threading.get_ident()
        return _page([summary(42, name="SSD Samsung 990 PRO 1 ТБ")])

    monkeypatch.setattr(product_admin_service, "list_products", list_products)
    ref = _store_image(deps_value)
    result = asyncio.run(identify_admin_product_by_image(ctx(deps_value), ref))
    assert result.status == "ok"
    assert len(factory.sessions) == 1
    assert factory.sessions[0].closed is True
    assert threads["lookup"] != threading.get_ident()


def test_lookup_session_is_closed_when_the_lookup_fails(monkeypatch) -> None:
    _install_fake_vision(monkeypatch, _clues())
    factory = RecordingSessionFactory()
    deps_value = deps(session_factory=factory)

    def failing(db, **kwargs):
        assert db.closed is False
        raise RuntimeError("catalog unavailable")

    monkeypatch.setattr(product_admin_service, "list_products", failing)
    ref = _store_image(deps_value)
    with pytest.raises(RuntimeError):
        asyncio.run(identify_admin_product_by_image(ctx(deps_value), ref))
    assert len(factory.sessions) == 1
    assert factory.sessions[0].closed is True
    assert factory.sessions[0].rolled_back is True
    # The search photograph is released even when the lookup failed.
    assert attachment_store.get(ref, deps_value.owner_scope) is None
