"""Authenticated BAO chat through the real application pipeline.

The provider is the approved deterministic test double, but the rest of the chain
is real: the protected router, the framed request contract, `BAODeps` with
`BAOBudget`, the shared `CountingModel` wrapper, the AG-UI adapter and the SSE
stream with its lifecycle callbacks.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from ag_ui.core import RunAgentInput
from fastapi.testclient import TestClient
from pydantic_ai.models.test import TestModel
from pydantic_ai.ui.ag_ui import AGUIAdapter

from app.ai.bao.dependencies import get_bao_session_factory
from app.ai.bao.orchestrator import build_agent_suite
from app.ai.bao.schemas import (
    Evidence,
    NavigationAction,
    ReviewSet,
    SearchResult,
    ToolResult,
    review_row_from_admin,
)
from app.ai.bao.stream_events import bao_result_value, blocks_from_tool_result
from app.ai.shared.model import CountingModel
from app.api.admin.ai import _bao_blocks
from app.api.deps import get_current_admin
from app.main import app
from tests.ai.bao.fakes import RecordingSessionFactory, deps, review_row


def _admin_user():
    return SimpleNamespace(id=7, role="admin", status="active", display_name="Admin")


@pytest.fixture()
def client(monkeypatch):
    suite = build_agent_suite(
        CountingModel(
            TestModel(
                custom_output_text="Я — PC Builder AI, помощник администратора.",
                call_tools=[],
            )
        )
    )
    monkeypatch.setattr("app.api.admin.ai.get_bao_agent_suite", lambda: suite)
    app.dependency_overrides[get_current_admin] = _admin_user
    app.dependency_overrides[get_bao_session_factory] = RecordingSessionFactory
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_current_admin, None)
        app.dependency_overrides.pop(get_bao_session_factory, None)


def _body(**overrides) -> dict:
    payload = {
        "threadId": "thread_bao_pipeline",
        "runId": "run_bao_pipeline",
        "state": {},
        "messages": [{"id": "m1", "role": "user", "content": "ты кто"}],
        "tools": [],
        "context": [],
        "forwardedProps": {
            "context": {"page": "/admin"},
            "locale": "ru",
            "purpose": "search",
        },
    }
    payload.update(overrides)
    return payload


def _event_types(text: str) -> list[str]:
    types: list[str] = []
    for line in text.splitlines():
        if not line.startswith("data:"):
            continue
        raw = line[5:].strip()
        if not raw:
            continue
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict) and isinstance(parsed.get("type"), str):
            types.append(parsed["type"])
    return types


def test_authenticated_admin_chat_streams_through_the_real_pipeline(client) -> None:
    response = client.post("/api/v1/admin/ai/chat", json=_body())
    assert response.status_code == 200
    errors = [line for line in response.text.splitlines() if "RUN_ERROR" in line]
    assert errors == [], errors
    events = _event_types(response.text)
    assert "RUN_STARTED" in events
    assert "RUN_FINISHED" in events
    assert "RUN_ERROR" not in events
    assert "TEXT_MESSAGE_CONTENT" in events


def test_purpose_is_explicit_and_not_derived_from_the_page(client) -> None:
    # A "publish"-looking page no longer turns a search photograph into publication.
    body = _body(
        forwardedProps={
            "context": {"page": "publish"},
            "locale": "ru",
            "purpose": "search",
        }
    )
    run_input = AGUIAdapter.build_run_input(json.dumps(body).encode("utf-8"))
    assert isinstance(run_input, RunAgentInput)
    from app.api.admin.ai import _extract_purpose

    assert _extract_purpose(run_input) == "search"

    publish_body = _body(
        forwardedProps={
            "context": {"page": "/admin/products"},
            "locale": "ru",
            "purpose": "publish",
        }
    )
    publish_input = AGUIAdapter.build_run_input(
        json.dumps(publish_body).encode("utf-8")
    )
    assert _extract_purpose(publish_input) == "publish"


def test_unknown_attachment_purpose_is_refused(client) -> None:
    body = _body(
        forwardedProps={
            "context": {"page": "/admin"},
            "locale": "ru",
            "purpose": "gallery",
        }
    )
    response = client.post("/api/v1/admin/ai/chat", json=body)
    assert response.status_code == 422


def test_verified_review_result_gets_an_actionable_navigation_without_a_model_call() -> (
    None
):
    dao = deps()
    review_set = ReviewSet(items=[], total=0, page=1, page_size=20, total_pages=1)
    dao.remember(
        "search",
        "last",
        ToolResult[SearchResult](
            status="empty",
            data=SearchResult(kind="reviews", reviews=review_set),
            applied_filters={"has_reply": False, "status": "all", "page": 1},
        ),
    )
    assert dao.navigation_results() == []
    blocks = _bao_blocks(dao)
    assert len(blocks) == 1
    assert blocks[0]["kind"] == "navigation"
    assert blocks[0]["destination"] == "reviews"
    assert blocks[0]["params"]["has_reply"] is False
    assert blocks[0]["state"] == "ready"

    single = deps()
    one = ReviewSet(
        items=[review_row_from_admin(review_row(17, product_id=42))],
        total=1,
        page=1,
        page_size=1,
        total_pages=1,
    )
    single.remember(
        "search",
        "last",
        ToolResult[SearchResult](
            status="ok",
            data=SearchResult(kind="reviews", reviews=one),
            applied_filters={"status": "all", "page": 1},
        ),
    )
    focus = _bao_blocks(single)
    assert focus[0]["params"]["focus_review_id"] == 17
    assert focus[0]["params"]["product_id"] == 42


def test_navigation_results_are_delivered_as_bao_result_blocks() -> None:
    navigation = ToolResult[NavigationAction](
        status="ok",
        data=NavigationAction(
            destination="reviews",
            label_key="admin.ai.open_reviews",
            params={"has_reply": False, "page": 1},
            state="ready",
        ),
        evidence=[Evidence(source="navigation_map", at=datetime.now(UTC))],
    )
    dao = deps()
    dao.remember_navigation(navigation)

    # Simulates the orchestrator tool being the only thing that ran this turn.
    assert dao.navigation_results()
    blocks = blocks_from_tool_result("prepare_admin_navigation", navigation)
    assert blocks == [
        {
            "kind": "navigation",
            "destination": "reviews",
            "label_key": "admin.ai.open_reviews",
            "params": {"has_reply": False, "page": 1},
            "state": "ready",
        }
    ]
    value = bao_result_value("run_x", blocks)
    assert value["run_id"] == "run_x"
    assert value["blocks"][0]["destination"] == "reviews"
