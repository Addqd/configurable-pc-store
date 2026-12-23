"""Regression tests for streamed tool sessions and session ownership/isolation."""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from ag_ui.core import RunAgentInput, UserMessage
from fastapi.testclient import TestClient
from pydantic_ai import Agent, RunContext
from pydantic_ai.models.test import TestModel

from app.ai.uxo.dependencies import (
    UserIdentity,
    UXODeps,
    get_ai_session_factory,
)
from app.ai.uxo.guards import RunBudget, chat_rate_limiter
from app.ai.uxo.schemas import ChatRequestContext
from app.api import ai as ai_api
from app.db.session import get_db_session
from app.main import app
from tests.ai.fakes import FakeSession, RecordingSessionFactory


def _deps(factory: RecordingSessionFactory) -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(thread_id="t1", run_id="r1", message="hi"),
        budget=RunBudget(max_delegations=2, timeout_seconds=60),
        session_factory=factory,
    )


def test_concurrent_tool_sessions_are_distinct_and_closed() -> None:
    factory = RecordingSessionFactory()
    deps = _deps(factory)
    barrier = threading.Barrier(2)
    seen: list[int] = []

    def worker() -> None:
        with deps.session_deps() as scoped:
            barrier.wait()
            assert scoped.db.closed is False
            assert scoped.user is not None and scoped.user.id == 7
            seen.append(scoped.db.session_id)
            time.sleep(0.02)
            assert scoped.db.closed is False

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(worker) for _ in range(2)]
        for future in futures:
            future.result()

    assert len(seen) == 2 and len(set(seen)) == 2
    assert len(factory.sessions) == 2
    assert all(session.closed for session in factory.sessions)
    assert not any(session.used_after_close for session in factory.sessions)


def test_tool_session_closes_and_rolls_back_on_exception() -> None:
    factory = RecordingSessionFactory()
    deps = _deps(factory)
    with pytest.raises(RuntimeError), deps.session_deps() as scoped:
        assert scoped.db.closed is False
        raise RuntimeError("boom")
    assert len(factory.sessions) == 1
    assert factory.sessions[0].closed is True
    assert factory.sessions[0].rolled_back is True


def test_streamed_tool_gets_own_session_after_request_session_closed(
    monkeypatch,
) -> None:
    """FastAPI scope=\"function\" cleanup must not break streamed tools.

    The request session is created only for synchronous pre-stream validation;
    when the streamed tool runs it must already be closed, and the tool must open
    and close its own session from the configured factory.
    """
    request_sessions: list[FakeSession] = []
    tool_state: dict[str, object] = {}

    def request_db():
        session = FakeSession(1000)
        request_sessions.append(session)
        try:
            yield session
        finally:
            session.close()

    factory = RecordingSessionFactory()
    agent: Agent[UXODeps, str] = Agent(
        TestModel(call_tools=["probe_db"], custom_output_text="Готово"),
        deps_type=UXODeps,
        output_type=str,
    )

    @agent.tool
    def probe_db(ctx: RunContext[UXODeps]) -> str:
        """Probe streamed tool session ownership."""
        assert not hasattr(ctx.deps, "db")
        tool_state["request_session_closed"] = (
            bool(request_sessions) and request_sessions[0].closed
        )
        with ctx.deps.session_deps() as scoped:
            tool_state["tool_session"] = scoped.db
            tool_state["tool_session_closed_during_call"] = scoped.db.closed
            return "ok"

    monkeypatch.setattr(
        ai_api,
        "get_agent_suite",
        lambda: SimpleNamespace(orchestrator=agent),
    )
    app.dependency_overrides[get_db_session] = request_db
    app.dependency_overrides[get_ai_session_factory] = lambda: factory
    chat_rate_limiter.clear()
    payload = RunAgentInput(
        thread_id="t1",
        run_id="r1",
        messages=[UserMessage(id="u1", content="hello")],
        tools=[],
        context=[],
        state={},
        forwarded_props={},
    )
    try:
        client = TestClient(app)
        response = client.post(
            "/api/v1/ai/chat",
            content=payload.model_dump_json(by_alias=True),
            headers={
                "accept": "text/event-stream",
                "content-type": "application/json",
            },
        )
    finally:
        app.dependency_overrides.pop(get_db_session, None)
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()

    assert response.status_code == 200
    assert "RUN_STARTED" in response.text
    assert tool_state["request_session_closed"] is True
    tool_session = tool_state["tool_session"]
    assert isinstance(tool_session, FakeSession)
    assert tool_session is not request_sessions[0]
    assert tool_state["tool_session_closed_during_call"] is False
    assert tool_session.closed is True
    assert all(session.closed for session in factory.sessions)
    assert request_sessions[0].closed is True
