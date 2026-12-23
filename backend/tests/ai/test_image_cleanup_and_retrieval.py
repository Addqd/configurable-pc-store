"""Async image processing, bounded catalog cover retrieval and image cleanup.

No real network, no database and no provider calls: AnyIO worker threads,
httpx MockTransport and the real FastAPI application with overridden
dependencies only.
"""

from __future__ import annotations

import asyncio
import io
import threading
from types import SimpleNamespace
from typing import Any

import httpx
from ag_ui.core import RunAgentInput, UserMessage
from fastapi.testclient import TestClient
from PIL import Image

from app.ai.shared import image_input
from app.ai.shared.image_input import (
    IMAGE_PROCESSING_CONCURRENCY,
    MAX_IMAGE_BYTES,
    RequestImage,
    run_image_processing,
)
from app.ai.uxo.dependencies import get_ai_session_factory
from app.ai.uxo.guards import chat_rate_limiter
from app.ai.uxo.skills.catalog.visual_product_search import handler as visual
from app.api import ai as ai_api
from app.main import app as fastapi_app
from tests.ai.fakes import RecordingSessionFactory

TRUSTED_ORIGIN = "https://cdn.pcbuilder.test"


def _png(size: tuple[int, int] = (40, 30)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, (30, 60, 90)).save(buffer, format="PNG")
    return buffer.getvalue()


def test_image_processing_runs_off_the_event_loop_in_a_worker_thread() -> None:
    main_thread = threading.current_thread().ident

    async def run() -> int | None:
        return await run_image_processing(lambda: threading.current_thread().ident)

    worker_thread = asyncio.run(run())
    assert worker_thread is not None
    assert worker_thread != main_thread


def test_image_processing_concurrency_is_bounded() -> None:
    active = {"now": 0, "peak": 0}
    lock = threading.Lock()

    def work() -> None:
        with lock:
            active["now"] += 1
            active["peak"] = max(active["peak"], active["now"])
        threading.Event().wait(0.01)
        with lock:
            active["now"] -= 1

    async def run_many() -> None:
        await asyncio.gather(*(run_image_processing(work) for _ in range(12)))

    asyncio.run(run_many())
    assert active["peak"] <= IMAGE_PROCESSING_CONCURRENCY


def test_validation_of_a_real_upload_runs_in_the_worker_pool(monkeypatch) -> None:
    threads: list[int] = []
    original = image_input.validate_image_bytes

    def spy(raw: bytes) -> RequestImage:
        threads.append(threading.current_thread().ident or 0)
        return original(raw)

    monkeypatch.setattr(ai_api, "validate_image_bytes", spy)
    main_thread = threading.current_thread().ident

    async def run() -> RequestImage:
        return await run_image_processing(spy, _png())

    result = asyncio.run(run())
    assert result.data
    assert threads and threads[0] != main_thread


def _cover_client(handler: Any) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _trust_settings(origins: list[str]) -> SimpleNamespace:
    return SimpleNamespace(ai_trusted_image_origins=origins)


def test_remote_cover_is_rejected_from_an_untrusted_origin(monkeypatch) -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        return httpx.Response(200, content=_png())

    monkeypatch.setattr(
        visual, "get_settings", lambda: _trust_settings([TRUSTED_ORIGIN])
    )
    client = _cover_client(handler)
    try:
        result = asyncio.run(
            visual._fetch_cover_bytes("https://evil.example/cover.png", client=client)
        )
    finally:
        asyncio.run(client.aclose())
    assert result is None
    assert calls["count"] == 0  # an untrusted destination is never contacted


def test_remote_cover_enforces_the_byte_limit_during_streaming(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        async def body():
            # No content-length: the limit must be enforced while streaming.
            chunk = b"x" * (512 * 1024)
            for _ in range(12):  # 6 MiB > 5 MiB limit
                yield chunk

        return httpx.Response(200, content=body())

    monkeypatch.setattr(
        visual, "get_settings", lambda: _trust_settings([TRUSTED_ORIGIN])
    )
    client = _cover_client(handler)
    try:
        result = asyncio.run(
            visual._fetch_cover_bytes(f"{TRUSTED_ORIGIN}/big.png", client=client)
        )
    finally:
        asyncio.run(client.aclose())
    assert result is None


def test_remote_cover_rejects_a_declared_oversized_body(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-length": str(MAX_IMAGE_BYTES + 1)}, content=b"small"
        )

    monkeypatch.setattr(
        visual, "get_settings", lambda: _trust_settings([TRUSTED_ORIGIN])
    )
    client = _cover_client(handler)
    try:
        result = asyncio.run(
            visual._fetch_cover_bytes(f"{TRUSTED_ORIGIN}/declared.png", client=client)
        )
    finally:
        asyncio.run(client.aclose())
    assert result is None


def test_remote_cover_never_follows_a_redirect(monkeypatch) -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(
            302, headers={"location": "https://evil.example/steal.png"}
        )

    monkeypatch.setattr(
        visual, "get_settings", lambda: _trust_settings([TRUSTED_ORIGIN])
    )
    client = _cover_client(handler)
    try:
        result = asyncio.run(
            visual._fetch_cover_bytes(f"{TRUSTED_ORIGIN}/redirect.png", client=client)
        )
    finally:
        asyncio.run(client.aclose())
    assert result is None
    assert calls == [f"{TRUSTED_ORIGIN}/redirect.png"]


def test_remote_cover_from_a_trusted_origin_is_streamed(monkeypatch) -> None:
    payload = _png()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=payload)

    monkeypatch.setattr(
        visual, "get_settings", lambda: _trust_settings([TRUSTED_ORIGIN])
    )
    client = _cover_client(handler)
    try:
        result = asyncio.run(
            visual._fetch_cover_bytes(f"{TRUSTED_ORIGIN}/ok.png", client=client)
        )
    finally:
        asyncio.run(client.aclose())
    assert result == payload


def test_managed_catalog_media_is_read_locally_without_network(monkeypatch) -> None:
    payload = _png()
    monkeypatch.setattr(visual, "_managed_media_bytes", lambda url: payload)
    monkeypatch.setattr(visual, "get_settings", lambda: _trust_settings([]))
    result = asyncio.run(visual._fetch_cover_bytes("/api/v1/media/products/case.png"))
    assert result == payload


# ── Cleanup coverage on early rejections ────────────────────────────────────


def _agui_payload() -> bytes:
    payload = RunAgentInput(
        thread_id="thread-dup",
        run_id="run-dup",
        messages=[UserMessage(id="u1", content="Найди похожий корпус")],
        tools=[],
        context=[],
        state={},
        forwarded_props={"locale": "ru", "has_image_attachment": True},
    )
    return payload.model_dump_json(by_alias=True).encode("utf-8")


def _binary_body(json_bytes: bytes, image_bytes: bytes) -> bytes:
    return len(json_bytes).to_bytes(4, "big") + json_bytes + image_bytes


def test_duplicate_conversation_rejection_releases_the_validated_image(
    monkeypatch,
) -> None:
    created: list[RequestImage] = []

    async def fake_processing(func: Any, *args: Any) -> RequestImage:
        image = RequestImage(
            data=b"normalized-bytes", media_type="image/png", width=8, height=8
        )
        created.append(image)
        return image

    monkeypatch.setattr(ai_api, "run_image_processing", fake_processing)
    guest_cookie = ai_api._sign_guest("dupguest")
    owner_scope = "guest:dupguest"
    assert ai_api.capacity.active_runs.acquire(owner_scope, "thread-dup") is True
    ai_api.chat_rate_limiter.clear()
    fastapi_app.dependency_overrides[get_ai_session_factory] = lambda: (
        RecordingSessionFactory()
    )
    try:
        client = TestClient(fastapi_app)
        response = client.post(
            "/api/v1/ai/chat",
            content=_binary_body(_agui_payload(), _png()),
            headers={
                "accept": "text/event-stream",
                "content-type": ai_api.AI_BINARY_CONTENT_TYPE,
            },
            cookies={"pc_ai_guest": guest_cookie},
        )
    finally:
        ai_api.capacity.active_runs.release(owner_scope, "thread-dup")
        fastapi_app.dependency_overrides.pop(get_ai_session_factory, None)
        ai_api.chat_rate_limiter.clear()

    assert response.status_code == 409
    assert response.json()["code"] == "ai_run_in_progress"
    assert len(created) == 1
    # Rejected duplicate conversation: the owned buffer is released immediately.
    assert created[0].data == b""


def test_invalid_agui_input_releases_the_validated_image(monkeypatch) -> None:
    created: list[RequestImage] = []

    async def fake_processing(func: Any, *args: Any) -> RequestImage:
        image = RequestImage(
            data=b"normalized-bytes", media_type="image/png", width=8, height=8
        )
        created.append(image)
        return image

    monkeypatch.setattr(ai_api, "run_image_processing", fake_processing)
    ai_api.chat_rate_limiter.clear()
    try:
        client = TestClient(fastapi_app)
        response = client.post(
            "/api/v1/ai/chat",
            content=_binary_body(b"{}", _png()),
            headers={
                "accept": "text/event-stream",
                "content-type": ai_api.AI_BINARY_CONTENT_TYPE,
            },
        )
    finally:
        ai_api.chat_rate_limiter.clear()
    assert response.status_code == 422
    assert len(created) == 1
    assert created[0].data == b""


def test_validation_rejection_creates_no_owned_image() -> None:
    # A GIF (unsupported) is rejected before any image resource is returned.
    buffer = io.BytesIO()
    Image.new("RGB", (16, 16), (1, 2, 3)).save(buffer, format="GIF")
    ai_api.chat_rate_limiter.clear()
    try:
        client = TestClient(fastapi_app)
        response = client.post(
            "/api/v1/ai/chat",
            content=_binary_body(_agui_payload(), buffer.getvalue()),
            headers={
                "accept": "text/event-stream",
                "content-type": ai_api.AI_BINARY_CONTENT_TYPE,
            },
        )
    finally:
        chat_rate_limiter.clear()
    assert response.status_code == 422
    assert "image_unsupported_format" in response.json().get("detail", "")
