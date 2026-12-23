"""Regression tests for the shared model contract of the BAO budget.

These tests exercise the **real** `app.ai.shared.model.CountingModel` wrapper with
a real `BAOBudget` and `ModelCallDiagnostics`, both for the non-streaming
(`request`) and the streaming (`request_stream`) provider path. Replacing
`CountingModel` with a fake would not establish that the budget satisfies the
`BudgetLike` contract used by the shared wrapper.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from pydantic_ai.messages import ModelRequest, ModelResponse, UserPromptPart
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.test import TestModel

from app.ai.bao.dependencies import BAOBudget
from app.ai.shared.budget import AggregateBudgetExceededError, RunDeadlineExceeded
from app.ai.shared.model import CountingModel
from app.ai.shared.run_context import (
    ModelCallDiagnostics,
    ModelRequestGate,
    reset_model_call_context,
    set_model_call_context,
)
from tests.ai.bao.fakes import RecordingSessionFactory, ctx, deps


def _messages() -> list[ModelRequest]:
    return [ModelRequest(parts=[UserPromptPart(content="ты кто")])]


def _counting_model() -> CountingModel:
    return CountingModel(TestModel(custom_output_text="PC Builder AI"))


def _diagnostics(
    budget: BAOBudget, *, reserve_seconds: float = 0.0
) -> ModelCallDiagnostics:
    return ModelCallDiagnostics(
        run_id="run_budget_contract",
        agent="orchestrator",
        stage="chat",
        budget=budget,
        reserve_seconds=reserve_seconds,
        request_limit=10,
        tool_calls_limit=12,
    )


@pytest.fixture(autouse=True)
def _clean_gate():
    ModelRequestGate.reset()
    yield
    ModelRequestGate.reset()


def test_bao_budget_satisfies_budget_like_contract() -> None:
    budget = BAOBudget()
    # The shared wrapper calls both methods with keyword-only reserve_seconds.
    budget.check_model_request_capacity(reserve_seconds=1.0)
    assert budget.requests_used == 0  # capacity check never charges
    assert budget.charge_model_request(reserve_seconds=1.0) == 1
    assert budget.requests_used == 1
    snapshot = budget.snapshot()
    # Keys consumed by `ModelCallDiagnostics.sync_from_budget`.
    assert snapshot["requests_used"] == 1
    assert snapshot["max_total_requests"] == budget.max_total_requests
    assert snapshot["tool_calls_used"] == 0
    assert snapshot["max_total_tool_calls"] == budget.max_total_tool_calls


def test_counting_model_non_streaming_charges_bao_budget_once() -> None:
    budget = BAOBudget()
    diagnostics = _diagnostics(budget)
    token = set_model_call_context(diagnostics)
    try:
        response = asyncio.run(
            _counting_model().request(_messages(), None, ModelRequestParameters())
        )
    finally:
        reset_model_call_context(token)
    assert isinstance(response, ModelResponse)
    assert budget.requests_used == 1
    assert diagnostics.aggregate_requests_used == 1
    assert diagnostics.aggregate_request_limit == budget.max_total_requests
    assert diagnostics.request_seq == 1


def test_counting_model_streaming_charges_bao_budget_once() -> None:
    budget = BAOBudget()
    diagnostics = _diagnostics(budget)

    async def run() -> None:
        token = set_model_call_context(diagnostics)
        try:
            async with _counting_model().request_stream(
                _messages(), None, ModelRequestParameters()
            ) as stream:
                async for _ in stream:
                    pass
        finally:
            reset_model_call_context(token)

    asyncio.run(run())
    assert budget.requests_used == 1
    assert diagnostics.aggregate_requests_used == 1
    assert diagnostics.request_seq == 1


def test_refused_attempt_never_charges_and_keeps_typed_error() -> None:
    budget = BAOBudget(max_total_requests=1)
    diagnostics = _diagnostics(budget)
    token = set_model_call_context(diagnostics)
    try:
        asyncio.run(
            _counting_model().request(_messages(), None, ModelRequestParameters())
        )
        assert budget.requests_used == 1
        with pytest.raises(AggregateBudgetExceededError):
            asyncio.run(
                _counting_model().request(_messages(), None, ModelRequestParameters())
            )
    finally:
        reset_model_call_context(token)
    assert budget.requests_used == 1


def test_reserved_execution_time_is_enforced_before_dispatch() -> None:
    budget = BAOBudget(timeout_seconds=5.0)
    diagnostics = _diagnostics(budget, reserve_seconds=30.0)
    token = set_model_call_context(diagnostics)
    try:
        with pytest.raises(RunDeadlineExceeded):
            asyncio.run(
                _counting_model().request(_messages(), None, ModelRequestParameters())
            )
    finally:
        reset_model_call_context(token)
    assert budget.requests_used == 0


def test_expired_bao_budget_refuses_provider_attempt() -> None:
    budget = BAOBudget(timeout_seconds=0.0)
    diagnostics = _diagnostics(budget)
    token = set_model_call_context(diagnostics)
    try:
        with pytest.raises(RunDeadlineExceeded):
            asyncio.run(
                _counting_model().request(_messages(), None, ModelRequestParameters())
            )
    finally:
        reset_model_call_context(token)
    assert budget.requests_used == 0
    assert diagnostics.aggregate_requests_used == 0


def test_recording_wrapper_awaits_asynchronous_specialist_handlers() -> None:
    from app.ai.bao.agents import _recording
    from app.ai.bao.schemas import ToolResult

    async def async_tool(ctx: Any, value: str) -> ToolResult[str]:
        await asyncio.sleep(0)
        return ToolResult[str](status="ok", data=value)

    def sync_tool(ctx: Any, value: str) -> ToolResult[str]:
        return ToolResult[str](status="ok", data=value)

    async_deps = deps(session_factory=RecordingSessionFactory())
    sync_deps = deps(session_factory=RecordingSessionFactory())

    async_wrapped = _recording("search", async_tool)
    resolved = asyncio.run(async_wrapped(ctx(async_deps), "verified"))
    stored_async = async_deps.recall("search", "last")
    assert not asyncio.iscoroutine(stored_async)
    assert stored_async is resolved

    sync_wrapped = _recording("analysis", sync_tool)
    resolved_sync = sync_wrapped(ctx(sync_deps), "verified")
    assert sync_deps.recall("analysis", "last") is resolved_sync
    assert not asyncio.iscoroutine(sync_deps.recall("analysis", "last"))
