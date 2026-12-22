"""Guards, tool permissions, proposal validation and AG-UI lifecycle tests.

No real DeepSeek call is ever made: agents are built with PydanticAI's local
`FunctionModel`/`TestModel`, and all service access is faked or monkeypatched.
"""

from __future__ import annotations

import asyncio
import json
from decimal import Decimal
from types import SimpleNamespace

import pytest
from ag_ui.core import RunAgentInput, UserMessage
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.ui.ag_ui import AGUIAdapter
from starlette.requests import Request

from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import (
    DelegationRejected,
    ModelBudgetExceededError,
    ModelRequestGate,
    RateLimitExceededError,
    RunBudget,
    SlidingWindowRateLimiter,
    clean_text,
)
from app.ai.uxo.orchestrator import create_agent_suite
from app.ai.uxo.prompt_loader import PROMPT_FILES, compose_instructions, load_prompt
from app.ai.uxo.proposal_validation import build_draft_snapshot, validate_proposal
from app.ai.uxo.schemas import (
    BuildDraftInput,
    BuildItemRef,
    CatalogResult,
    ChatRequestContext,
    ProposalValidationRequest,
    slots_signature,
)
from app.ai.uxo.stream_events import (
    SUPPORTED_EVENT_TYPES,
    agent_for_tool,
    blocks_from_tool_result,
    custom_result_event,
    products_from_blocks,
)
from app.services.errors import ServiceUnavailableError
from tests.ai.fakes import RecordingSessionFactory, product

_MISSING = object()


def _deps(user=None, draft=None, previous=None) -> UXODeps:
    identity = (
        UserIdentity(id=user.id, role=getattr(user, "role", "user"))
        if user is not None
        else None
    )
    return UXODeps(
        user=identity,
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(
            thread_id="t1", run_id="r1", message="hi", user_id=getattr(user, "id", None)
        ),
        draft_snapshot=draft,
        previous_snapshot=previous,
        budget=RunBudget(max_delegations=2, timeout_seconds=60),
        session_factory=RecordingSessionFactory(),
    )


def _tool_names(agent) -> set[str]:
    return set(agent._function_toolset.tools.keys())


def test_prompt_files_exist_and_compose() -> None:
    for name in (
        "common.md",
        "orchestrator.md",
        "catalog.md",
        "builder.md",
        "value.md",
        "store_profile.md",
    ):
        assert name in PROMPT_FILES
        assert load_prompt(name)
    orchestrator = compose_instructions("orchestrator.md", include_store_profile=True)
    assert "PC Builder" in orchestrator and "untrusted DATA" in orchestrator
    with pytest.raises(FileNotFoundError):
        load_prompt("../../etc/passwd")


def test_model_factory_fails_closed_without_key(monkeypatch) -> None:
    from app.ai.shared import model as model_module

    fake_settings = SimpleNamespace(
        deepseek_api_key=None,
        deepseek_model="deepseek-flash",
        ai_model_requests_per_window=120,
        ai_model_window_seconds=60.0,
    )
    monkeypatch.setattr(model_module, "get_settings", lambda: fake_settings)
    model_module.clear_model_cache()
    with pytest.raises(ServiceUnavailableError):
        model_module.get_deepseek_model()


def test_model_request_gate_removed_global_window_and_keeps_test_budget() -> None:
    ModelRequestGate.reset()
    # The historical global 120-requests-per-minute window is removed: a
    # legitimate burst above 120 provider attempts within one minute must not
    # fail. Only the explicit temporary live-test budget and diagnostics remain.
    for index in range(200):
        assert ModelRequestGate.consume(now=100.0 + index * 0.01) == index + 1
    assert ModelRequestGate.attempted() == 200
    assert not hasattr(ModelRequestGate, "configure_production")

    # Temporary live-test budget is explicit, separate, and does not arm itself.
    ModelRequestGate.reset()
    ModelRequestGate.arm_temporary_budget(2)
    ModelRequestGate.consume(now=200.0)
    ModelRequestGate.consume(now=201.0)
    with pytest.raises(ModelBudgetExceededError):
        ModelRequestGate.consume(now=202.0)
    assert ModelRequestGate.temporary_used() == 2
    ModelRequestGate.clear_temporary_budget()
    assert ModelRequestGate.consume(now=203.0) == 3
    ModelRequestGate.reset()


def test_rate_limiter_and_text_guards() -> None:
    limiter = SlidingWindowRateLimiter(window_seconds=60)
    limiter.check("guest:a", 2)
    limiter.check("guest:a", 2)
    with pytest.raises(RateLimitExceededError):
        limiter.check("guest:a", 2)
    limiter.check("guest:b", 2)
    assert clean_text("a\x00b\n") == "ab"
    assert len(clean_text("x" * 100, 10)) == 10


def test_run_budget_timeout_and_loops() -> None:
    budget = RunBudget(max_delegations=2, timeout_seconds=0)
    with pytest.raises(DelegationRejected) as expired:
        budget.reserve_delegation("catalog")
    assert expired.value.code == "deadline_exceeded"

    fresh = RunBudget(max_delegations=5, timeout_seconds=60)
    fresh.reserve_delegation("catalog")
    with pytest.raises(DelegationRejected) as duplicate:
        fresh.reserve_delegation("catalog")
    assert duplicate.value.code == "already_attempted"
    fresh.complete_delegation("catalog", success=False)
    with pytest.raises(DelegationRejected) as failed:
        fresh.reserve_delegation("catalog")
    assert failed.value.code == "already_failed"
    fresh.reserve_delegation("builder")
    fresh.complete_delegation("builder", success=True)
    with pytest.raises(DelegationRejected) as succeeded:
        fresh.reserve_delegation("builder")
    assert succeeded.value.code == "already_attempted"


def test_tool_error_classification_and_clean_russian_messages() -> None:
    from pydantic_ai.exceptions import ModelHTTPError, RunTimedOut, UsageLimitExceeded

    from app.ai.uxo.agents import tool_error_from

    assert tool_error_from(PermissionError("x")) == tool_error_from(
        PermissionError("y")
    )
    assert tool_error_from(PermissionError("x")).kind == "authorization_error"
    assert tool_error_from(PermissionError("x")).message == "Требуется авторизация"
    assert tool_error_from(TimeoutError("x")).kind == "timeout"
    assert (
        tool_error_from(TimeoutError("x")).message
        == "Превышено время ожидания операции"
    )
    assert tool_error_from(RunTimedOut("x"), scope="run").kind == "run_timeout"
    assert (
        tool_error_from(TimeoutError("x"), scope="specialist").kind
        == "specialist_timeout"
    )
    assert tool_error_from(TimeoutError("x"), scope="tool").kind == "tool_timeout"
    assert tool_error_from(UsageLimitExceeded("x")).kind == "budget_exceeded"
    assert (
        tool_error_from(
            UsageLimitExceeded(
                "The next request would exceed the request_limit of 4 (requests=4)"
            )
        ).kind
        == "request_limit_exceeded"
    )
    assert (
        tool_error_from(
            UsageLimitExceeded(
                "The next tool call(s) would exceed the tool_calls_limit of 6 (tool_calls=7)"
            )
        ).kind
        == "tool_calls_limit_exceeded"
    )
    assert (
        tool_error_from(UsageLimitExceeded("x")).message
        == "Превышен бюджет выполнения запроса"
    )
    assert (
        tool_error_from(ModelHTTPError(429, "deepseek", body=None)).kind
        == "provider_rate_limited"
    )
    assert (
        tool_error_from(ModelHTTPError(402, "deepseek", body=None)).kind
        == "provider_quota_exceeded"
    )
    assert (
        tool_error_from(ModelHTTPError(503, "deepseek", body=None)).kind
        == "provider_unavailable"
    )
    assert (
        tool_error_from(ModelHTTPError(401, "deepseek", body=None)).kind
        == "authorization_error"
    )
    assert tool_error_from(ValueError("bad input")).kind == "validation"
    for error in (PermissionError("x"), TimeoutError("x"), ValueError("x")):
        message = tool_error_from(error).message
        assert "Рў" not in message and "Рћ" not in message
    assert (
        tool_error_from(DelegationRejected("already_failed", "x")).kind
        == "duplicate_delegation"
    )
    assert (
        tool_error_from(DelegationRejected("budget_exceeded", "x")).kind
        == "aggregate_budget_exceeded"
    )


def test_agent_tool_registration_boundaries() -> None:
    suite = create_agent_suite(TestModel())
    assert _tool_names(suite.orchestrator) == {
        "get_store_info",
        "delegate_to_catalog",
        "delegate_to_builder",
        "delegate_to_value",
    }
    assert _tool_names(suite.catalog) == {
        "search_products",
        "get_products_by_ids",
        "search_products_by_image",
        "get_product_details",
        "get_category_filters",
        "identify_product",
        "get_product_images",
        "get_product_availability",
    }
    assert _tool_names(suite.builder) == {
        "get_current_configuration",
        "list_saved_builds",
        "get_saved_build",
        "check_compatibility",
        "get_component_candidates",
        "create_build_proposal",
        "create_build_changeset",
        "propose_rollback",
    }
    assert _tool_names(suite.value) == {
        "get_current_prices",
        "compare_products",
        "compare_configurations",
        "calculate_price_difference",
        "evaluate_budget",
    }
    all_tools = (
        _tool_names(suite.orchestrator)
        | _tool_names(suite.catalog)
        | _tool_names(suite.builder)
        | _tool_names(suite.value)
    )
    forbidden = {
        "execute_sql",
        "run_python",
        "shell",
        "http_get",
        "update_build",
        "create_build",
        "delete_build",
        "add_to_cart",
        "checkout",
        "admin",
    }
    assert not (all_tools & forbidden)


def test_agent_instructions_include_real_context_and_no_secrets() -> None:
    captured: dict[str, str] = {}

    def reply(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        captured["instructions"] = info.instructions or ""
        return ModelResponse(parts=[TextPart("ok")])

    suite = create_agent_suite(FunctionModel(reply))
    result = suite.orchestrator.run_sync("Привет", deps=_deps())
    assert result.output == "ok"
    instructions = captured["instructions"]
    assert "PC Builder" in instructions
    assert "locale: ru" in instructions
    assert "identity: guest" in instructions
    assert "sk-" not in instructions


def test_agent_delegation_tool_consumes_budget_without_paid_call() -> None:
    suite = create_agent_suite(TestModel())
    deps = _deps()
    deps.budget = RunBudget(max_delegations=0, timeout_seconds=60)
    # The model returns an empty output; direct tool call via test model tool_name.
    model = TestModel(call_tools=["delegate_to_catalog"])
    suite = create_agent_suite(model)
    result = suite.orchestrator.run_sync("найди видеокарту", deps=deps)
    # Budget exhausted: the tool returns a typed budget error instead of calling a model.
    assert result.output is not None
    tool_messages = [
        m
        for m in result.all_messages()
        if getattr(m, "parts", None)
        and any(getattr(p, "part_kind", "") == "tool-return" for p in m.parts)
    ]
    if tool_messages:
        payload = tool_messages[0].parts[0].content
        assert "budget_exceeded" in str(payload)


def test_saved_build_tool_denies_anonymous() -> None:
    model = TestModel(
        call_tools=["list_saved_builds"],
        custom_output_args={
            "notes": ["Требуется вход в аккаунт."],
            "status": "clarification",
        },
    )
    suite = create_agent_suite(model)
    result = suite.builder.run_sync("покажи сохранённые сборки", deps=_deps(user=None))
    text = " ".join(
        str(part.content)
        for message in result.all_messages()
        for part in getattr(message, "parts", [])
        if getattr(part, "part_kind", "") == "tool-return"
    )
    assert "unauthorized" in text
    assert result.output is not None


def test_catalog_tool_returns_only_real_records(monkeypatch) -> None:
    from app.services import catalog as catalog_service

    detail = SimpleNamespace(
        id=1,
        slug="gpu-1",
        name="GPU 1",
        price=Decimal(10000),
        stock_quantity=2,
        is_active=True,
        cover_image_url="/gpu.jpg",
        images=[],
        category=SimpleNamespace(slug="gpu", name="GPU"),
        product_type=SimpleNamespace(name="GPU"),
        manufacturer=SimpleNamespace(name="M"),
        characteristics=[],
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {1: detail} if ids else {},
    )
    model = TestModel(
        call_tools=["get_product_details"],
        custom_output_args={"products": [], "notes": ["ok"]},
    )
    suite = create_agent_suite(model)
    result = suite.catalog.run_sync("детали товара", deps=_deps())
    assert result.output is not None
    assert isinstance(result.output, CatalogResult)


def test_proposal_validation_rejects_stale_and_bad_products(monkeypatch) -> None:
    from app.ai.uxo import proposal_validation as pv
    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    good = SimpleNamespace(
        id=1,
        slug="cpu-1",
        name="CPU 1",
        price=Decimal(10000),
        stock_quantity=3,
        is_active=True,
        cover_image_url="/cpu.jpg",
        images=[],
        category=SimpleNamespace(slug="cpu", name="CPU"),
        product_type=SimpleNamespace(name="CPU"),
        manufacturer=SimpleNamespace(name="M"),
        characteristics=[],
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {1: good} if 1 in ids else {},
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_slot_compatibility",
        lambda db, pid, slot: SimpleNamespace(
            status="compatible" if pid == 1 and slot == "cpu" else "incompatible",
            message="x",
        ),
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_selections",
        lambda db, sel: SimpleNamespace(status="unknown", items=[]),
    )
    monkeypatch.setattr(
        pv,
        "check_build_selection",
        lambda selection, deps: __import__(
            "app.ai.uxo.schemas", fromlist=["CompatibilityReport"]
        ).CompatibilityReport(overall_status="unknown"),
    )

    from app.ai.uxo.proposals import proposal_registry
    from app.schemas.build import VALID_SLOTS

    empty = {slot: None for slot in VALID_SLOTS}
    empty_sig = slots_signature(empty)

    def register(
        *, operation: str = "new_build", target: dict, allowed: list[str] | None = None
    ) -> str:
        proposal_registry.reset()
        return proposal_registry.register(
            owner_key="guest",
            thread_id="t-guards",
            draft_id=None,
            editing_build_id=None,
            initial_revision=None,
            baseline_slots=empty,
            operation=operation,
            allowed_slots=allowed or list(VALID_SLOTS),
            removal_allowed=False,
            target_slots=target,
        ).proposal_id

    ok_id = register(target={"cpu": 1})
    ok = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=ok_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            expected_total_rub=Decimal(10000),
        ),
    )
    assert ok.valid and not ok.stale and not ok.price_changed
    assert ok.total_price_rub == Decimal(10000)
    assert ok.signature == slots_signature({"cpu": 1})

    stale_id = register(target={"cpu": 1}, operation="modify_slots", allowed=["cpu"])
    stale = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=stale_id,
            baseline_signature=empty_sig,
            current_signature=slots_signature({"cpu": 2}),
        ),
    )
    assert not stale.valid and stale.stale
    assert "stale_baseline" in stale.reasons

    bad_id = register(target={"cpu": 9})
    bad = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=9)],
            proposal_id=bad_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert not bad.valid and any("unavailable_product" in r for r in bad.reasons)

    wrong_id = register(target={"gpu": 1})
    wrong = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="gpu", product_id=1)],
            proposal_id=wrong_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert not wrong.valid and any("slot_mismatch" in r for r in wrong.reasons)

    price_id = register(target={"cpu": 1})
    price = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=price_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            expected_total_rub=Decimal(999),
        ),
    )
    assert not price.valid and price.price_changed


def test_build_draft_snapshot_flags_unknown_ids_without_removals(monkeypatch) -> None:
    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service,
        "get_products_for_build_editor",
        lambda db, ids: {5: object()} if 5 in ids else {},
    )
    result = build_draft_snapshot(
        SimpleNamespace(),
        BuildDraftInput(slots={"cpu": 5, "gpu": 999}, editing_build_id=3),
        owner_scope="user:1",
    )
    assert result is not None
    # A resolvable id stays; an unverifiable id is flagged instead of being
    # silently dropped (which would turn a data error into a removal).
    assert result.slots.cpu == 5 and result.slots.gpu == 999
    assert result.invalid_slots == ["gpu"]
    assert result.editing_build_id == 3
    assert result.owner_scope == "user:1"
    assert build_draft_snapshot(SimpleNamespace(), None, owner_scope="guest") is None


def test_stream_events_mapping_and_custom_event() -> None:
    p = product(1)
    blocks = blocks_from_tool_result("delegate_to_catalog", CatalogResult(products=[p]))
    assert blocks[0].kind == "products"
    assert products_from_blocks(blocks)[0].product_id == 1
    assert blocks_from_tool_result("get_store_info", {"topic": "x"}) == []
    event = custom_result_event("uxo_result", {"kind": "products"})
    assert event["type"] == "CUSTOM" and event["name"] == "uxo_result"
    assert agent_for_tool("delegate_to_builder") == "builder"
    assert agent_for_tool("get_store_info") is None
    assert {
        "RUN_STARTED",
        "TOOL_CALL_RESULT",
        "RUN_FINISHED",
        "RUN_ERROR",
        "CUSTOM",
    } <= set(SUPPORTED_EVENT_TYPES)


def _agui_input(text: str) -> bytes:
    payload = RunAgentInput(
        thread_id="t1",
        run_id="r1",
        messages=[UserMessage(id="u1", content=text)],
        tools=[],
        context=[],
        state={},
        forwarded_props={},
    )
    return payload.model_dump_json(by_alias=True).encode()


def _request(body: bytes, accept: str = "text/event-stream") -> Request:
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/ai/chat",
        "headers": [
            (b"accept", accept.encode()),
            (b"content-type", b"application/json"),
        ],
    }
    return Request(scope, receive)


def test_agui_adapter_streams_official_lifecycle_with_local_model() -> None:
    model = TestModel(custom_output_text="Здравствуйте! Чем помочь?")
    suite = create_agent_suite(model)
    request = _request(_agui_input("Привет"))
    response = asyncio.run(
        AGUIAdapter.dispatch_request(request, agent=suite.orchestrator, deps=_deps())
    )
    body = b""

    async def collect():
        nonlocal body
        async for chunk in response.body_iterator:
            body += chunk if isinstance(chunk, bytes) else chunk.encode()

    asyncio.run(collect())
    text = body.decode()
    events = [
        json.loads(line[5:].strip())
        for line in text.splitlines()
        if line.startswith("data:")
    ]
    types = [e.get("type") for e in events]
    assert "RUN_STARTED" in types
    assert "TEXT_MESSAGE_START" in types
    assert "TEXT_MESSAGE_CONTENT" in types
    assert "RUN_FINISHED" in types
    contents = "".join(
        e.get("delta", "") for e in events if e.get("type") == "TEXT_MESSAGE_CONTENT"
    )
    assert "Здравствуйте" in contents


def test_agui_adapter_emits_tool_call_events_for_delegation() -> None:
    # Orchestrator uses a streaming-capable local TestModel that calls the
    # delegation tool once; the specialist answers through its structured output.
    from app.ai.uxo.agents import build_catalog_agent
    from app.ai.uxo.orchestrator import build_orchestrator

    catalog = build_catalog_agent(
        TestModel(custom_output_args={"products": [], "notes": ["ok"]})
    )
    orchestrator = build_orchestrator(
        TestModel(call_tools=["delegate_to_catalog"], custom_output_text="Готово"),
        catalog,
        catalog,
        catalog,  # type: ignore[arg-type]
    )
    request = _request(_agui_input("найди видеокарту"))
    response = asyncio.run(
        AGUIAdapter.dispatch_request(request, agent=orchestrator, deps=_deps())
    )
    body = b""

    async def collect():
        nonlocal body
        async for chunk in response.body_iterator:
            body += chunk if isinstance(chunk, bytes) else chunk.encode()

    asyncio.run(collect())
    events = [
        json.loads(line[5:].strip())
        for line in body.decode().splitlines()
        if line.startswith("data:")
    ]
    types = [e.get("type") for e in events]
    assert "TOOL_CALL_START" in types
    assert "TOOL_CALL_RESULT" in types
    names = [
        e.get("toolCallName") for e in events if e.get("type") == "TOOL_CALL_START"
    ]
    assert "delegate_to_catalog" in names
    assert agent_for_tool("delegate_to_catalog") == "catalog"
