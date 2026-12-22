"""Exception-safe BAO run lifecycle: one idempotent cleanup path.

Deterministic doubles only: the provider is `TestModel` or a fake dispatch, no
database and no paid calls. Every scenario asserts that whatever the request
actually acquired is released exactly once — and that cancellation is never
turned into a successful response.
"""

from __future__ import annotations

import asyncio
import io
import json
from types import SimpleNamespace

import pytest
from PIL import Image
from pydantic_ai.models.test import TestModel
from starlette.requests import Request
from starlette.responses import StreamingResponse

from app.ai.bao.attachments import (
    AttachmentQuotaExceededError,
    AttachmentStorageFullError,
    attachment_store,
)
from app.ai.bao.orchestrator import build_agent_suite
from app.ai.bao.proposals import bao_proposal_registry
from app.ai.bao.references import reference_registry
from app.ai.shared.concurrency import (
    BAO_DOMAIN,
    UXO_DOMAIN,
    CapacitySettings,
    capacity,
)
from app.api.admin import ai as admin_ai
from app.services.errors import ServiceUnavailableError
from tests.ai.bao.fakes import RecordingSessionFactory

ADMIN = SimpleNamespace(id=7, role="admin", status="active", display_name="Admin")


@pytest.fixture(autouse=True)
def _isolated_state():
    attachment_store.reset()
    bao_proposal_registry.reset()
    reference_registry.reset()
    capacity.configure(
        CapacitySettings(
            max_active_runs=4,
            max_waiting_runs=4,
            admission_wait_seconds=0.05,
            max_provider_calls=4,
            provider_wait_seconds=0.05,
        )
    )
    yield
    attachment_store.reset()
    bao_proposal_registry.reset()
    reference_registry.reset()
    capacity.reset()


async def _settle(turns: int = 10) -> None:
    for _ in range(turns):
        await asyncio.sleep(0)


async def _wait_until(predicate, timeout: float = 5.0) -> None:
    """Condition-based wait with a bounded deadline (never a fixed sleep)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError("expected state was not reached in time")
        await asyncio.sleep(0.002)


def _png_bytes() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (16, 16), (10, 20, 30)).save(buffer, format="PNG")
    return buffer.getvalue()


def _payload(
    *,
    text: str = "ты кто",
    thread_id: str = "thread_life",
    run_id: str = "run_life",
    purpose: str = "search",
    files: list[dict[str, object]] | None = None,
) -> dict:
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": [{"id": "m1", "role": "user", "content": text}],
        "tools": [],
        "context": [],
        "forwardedProps": {
            "context": {"page": "/admin"},
            "locale": "ru",
            "purpose": purpose,
        },
        "files": files or [],
    }


def _request(
    payload: dict | None = None,
    *,
    content_type: str = "application/json",
    body: bytes | None = None,
) -> Request:
    raw = (
        body if body is not None else json.dumps(payload or _payload()).encode("utf-8")
    )
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/admin/ai/chat",
        "headers": [
            (b"content-type", content_type.encode("ascii")),
            (b"accept", b"text/event-stream"),
        ],
        "query_string": b"",
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
        "scheme": "http",
        "root_path": "",
        "http_version": "1.1",
    }
    delivered = {"done": False}

    async def receive() -> dict[str, object]:
        if delivered["done"]:
            return {"type": "http.disconnect"}
        delivered["done"] = True
        return {"type": "http.request", "body": raw, "more_body": False}

    return Request(scope, receive)


def _binary_request(images: int, *, purpose: str = "publish") -> Request:
    blobs = [_png_bytes() for _ in range(images)]
    files = [
        {"filename": f"photo-{index}.png", "size": len(blob)}
        for index, blob in enumerate(blobs)
    ]
    metadata = json.dumps(_payload(purpose=purpose, files=files)).encode("utf-8")
    frame = len(metadata).to_bytes(4, "big") + metadata + b"".join(blobs)
    return _request(
        content_type=admin_ai.ADMIN_AI_BINARY_CONTENT_TYPE,
        body=frame,
    )


def _assert_nothing_held() -> None:
    assert capacity.runs.active == 0
    assert capacity.runs.waiting == 0
    assert capacity.runs.reserved_in_use == 0
    assert capacity.active_runs.size() == 0
    assert attachment_store.size() == 0
    assert (
        getattr(capacity.runs._semaphore, "_value", -1) == capacity.runs.shared_capacity
    )


def _working_suite() -> object:
    return build_agent_suite(TestModel(custom_output_text="Готово.", call_tools=[]))


def test_suite_initialization_failure_releases_every_resource(monkeypatch) -> None:
    def unavailable() -> object:
        raise ServiceUnavailableError("AI model is not configured")

    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", unavailable)

    async def scenario() -> None:
        with pytest.raises(ServiceUnavailableError):
            await admin_ai.admin_chat(
                _binary_request(2), ADMIN, RecordingSessionFactory
            )
        _assert_nothing_held()

    asyncio.run(scenario())


def test_dispatch_failure_releases_every_resource(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    async def failing_dispatch(*args: object, **kwargs: object) -> object:
        raise RuntimeError("adapter blew up")

    monkeypatch.setattr(admin_ai.AGUIAdapter, "dispatch_request", failing_dispatch)

    async def scenario() -> None:
        with pytest.raises(ServiceUnavailableError):
            await admin_ai.admin_chat(
                _binary_request(1), ADMIN, RecordingSessionFactory
            )
        _assert_nothing_held()

    asyncio.run(scenario())


def test_request_serialization_failure_releases_every_resource(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    def broken_dumps(*args: object, **kwargs: object) -> str:
        raise ValueError("serialization failed")

    monkeypatch.setattr(admin_ai.json, "dumps", broken_dumps)

    async def scenario() -> None:
        with pytest.raises(ValueError):
            await admin_ai.admin_chat(
                _binary_request(1), ADMIN, RecordingSessionFactory
            )
        _assert_nothing_held()

    asyncio.run(scenario())


def test_stream_wrapper_construction_failure_releases_every_resource(
    monkeypatch,
) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    def broken_wrapper(*args: object, **kwargs: object) -> object:
        raise RuntimeError("wrapper construction failed")

    monkeypatch.setattr(admin_ai, "_with_stream_lifecycle", broken_wrapper)

    async def scenario() -> None:
        with pytest.raises(RuntimeError):
            await admin_ai.admin_chat(
                _binary_request(1), ADMIN, RecordingSessionFactory
            )
        _assert_nothing_held()

    asyncio.run(scenario())


def test_badeps_initialization_failure_releases_every_resource(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    def broken_deps(*args: object, **kwargs: object) -> object:
        raise RuntimeError("deps initialization failed")

    monkeypatch.setattr(admin_ai, "BAODeps", broken_deps)

    async def scenario() -> None:
        with pytest.raises(RuntimeError):
            await admin_ai.admin_chat(
                _binary_request(1), ADMIN, RecordingSessionFactory
            )
        _assert_nothing_held()

    asyncio.run(scenario())


def test_normal_completion_releases_everything_after_the_stream(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    async def scenario() -> None:
        response = await admin_ai.admin_chat(
            _binary_request(1), ADMIN, RecordingSessionFactory
        )
        # Ownership moved to the stream lifecycle: capacity is held while open.
        assert capacity.runs.active == 1
        assert capacity.active_runs.size() == 1
        assert attachment_store.size() == 1
        async for _ in response.body_iterator:
            pass
        _assert_nothing_held()

    asyncio.run(scenario())


def test_client_disconnect_during_streaming_releases_everything(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    async def slow() -> object:
        yield b"data: first\n\n"
        await asyncio.Event().wait()

    async def fake_dispatch(*args: object, **kwargs: object) -> StreamingResponse:
        return StreamingResponse(slow(), media_type="text/event-stream")

    monkeypatch.setattr(admin_ai.AGUIAdapter, "dispatch_request", fake_dispatch)

    async def scenario() -> None:
        response = await admin_ai.admin_chat(
            _binary_request(1), ADMIN, RecordingSessionFactory
        )

        async def consume() -> None:
            async for _ in response.body_iterator:
                pass

        consumer = asyncio.create_task(consume())
        await _settle()
        assert capacity.runs.active == 1
        consumer.cancel()
        with pytest.raises(asyncio.CancelledError):
            await consumer
        _assert_nothing_held()

    asyncio.run(scenario())


def test_stream_closed_before_the_first_chunk_releases_everything(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    async def slow() -> object:
        yield b"data: never\n\n"

    async def fake_dispatch(*args: object, **kwargs: object) -> StreamingResponse:
        return StreamingResponse(slow(), media_type="text/event-stream")

    monkeypatch.setattr(admin_ai.AGUIAdapter, "dispatch_request", fake_dispatch)

    async def scenario() -> None:
        response = await admin_ai.admin_chat(
            _binary_request(1), ADMIN, RecordingSessionFactory
        )
        # The body iterator is never started: closing it still finalizes the run,
        # exactly like the background fallback attached to the response.
        await response.body_iterator.aclose()
        await response.background()
        _assert_nothing_held()

    asyncio.run(scenario())


def test_response_without_body_iterator_releases_immediately() -> None:
    released: list[bool] = []
    response = SimpleNamespace()
    result = admin_ai._with_stream_lifecycle(
        response,  # type: ignore[arg-type]
        SimpleNamespace(budget=None),
        "run_no_iterator",
        on_close=lambda: released.append(True),
    )
    assert result is response
    assert released == [True]


def test_cancellation_while_waiting_for_admission_releases_everything(
    monkeypatch,
) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)

    async def scenario() -> None:
        # A long admission wait keeps the cancellation deterministic even though
        # the uploaded image is validated in a worker thread.
        capacity.configure(
            CapacitySettings(
                max_active_runs=4,
                max_waiting_runs=4,
                admission_wait_seconds=10.0,
                max_provider_calls=4,
                provider_wait_seconds=0.05,
            )
        )
        # Occupy the whole shared pool and the administrative reservation.
        held = [
            await capacity.runs.acquire_lease(UXO_DOMAIN)
            for _ in range(capacity.runs.shared_capacity)
        ]
        reserved = await capacity.runs.acquire_lease(BAO_DOMAIN)
        assert reserved.reserved is True

        task = asyncio.create_task(
            admin_ai.admin_chat(_binary_request(1), ADMIN, RecordingSessionFactory)
        )
        await _wait_until(lambda: capacity.runs.waiting == 1)
        assert capacity.active_runs.size() == 1
        assert attachment_store.size() == 1

        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

        # Only the unrelated holders remain; nothing of the cancelled request.
        assert capacity.runs.active == len(held) + 1
        assert capacity.runs.waiting == 0
        assert capacity.runs.reserved_in_use == 1
        assert capacity.active_runs.size() == 0
        assert attachment_store.size() == 0

        for item in held:
            item.release()
        reserved.release()
        _assert_nothing_held()

    asyncio.run(scenario())


def test_rejected_attachment_batch_releases_only_its_own_files(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)
    # The second upload of the batch cannot fit: the whole batch is refused.
    monkeypatch.setattr(attachment_store, "_max_entries", 1)

    async def scenario() -> None:
        with pytest.raises(AttachmentStorageFullError) as error:
            await admin_ai.admin_chat(
                _binary_request(2), ADMIN, RecordingSessionFactory
            )
        assert error.value.status_code == 503
        _assert_nothing_held()

    asyncio.run(scenario())


def test_owner_quota_refusal_is_http_429_before_streaming(monkeypatch) -> None:
    monkeypatch.setattr(admin_ai, "get_bao_agent_suite", _working_suite)
    monkeypatch.setattr(attachment_store, "_max_owner_bytes", 8)

    async def scenario() -> None:
        with pytest.raises(AttachmentQuotaExceededError) as error:
            await admin_ai.admin_chat(
                _binary_request(1), ADMIN, RecordingSessionFactory
            )
        assert error.value.status_code == 429
        assert error.value.code == "ai_attachment_quota_exceeded"
        _assert_nothing_held()

    asyncio.run(scenario())
