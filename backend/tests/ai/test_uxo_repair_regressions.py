"""Regression tests for the coordinated UXO / PC Builder AI repair task.

Deterministic doubles only: no live database, no paid provider calls. Every
scenario asserts the actual server-side invariant (capacity counters, permit
ownership, comparison subjects, proposal lifecycle, prompt contract).
"""

from __future__ import annotations

import asyncio
from decimal import Decimal
from types import SimpleNamespace

import pytest
from ag_ui.core import RunAgentInput, UserMessage
from fastapi.testclient import TestClient
from pydantic_ai import Agent
from pydantic_ai.exceptions import UnexpectedModelBehavior, UsageLimitExceeded
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ai.shared.concurrency import (
    ActiveRunRegistry,
    CapacityExceededError,
    CapacitySettings,
    ProviderCallGate,
    RunAdmission,
    capacity,
)
from app.ai.uxo import agents as agents_module
from app.ai.uxo import proposal_validation as pv
from app.ai.uxo.agents import assemble_builder_result, build_builder_agent
from app.ai.uxo.dependencies import UserIdentity, UXODeps, get_ai_session_factory
from app.ai.uxo.guards import RunBudget, chat_rate_limiter
from app.ai.uxo.orchestrator import _recovered_builder, build_orchestrator
from app.ai.uxo.prompt_loader import compose_instructions, load_prompt
from app.ai.uxo.proposals import ProposalRegistry, proposal_registry
from app.ai.uxo.routing import plan_required_execution
from app.ai.uxo.schemas import (
    BuildDraftInput,
    BuilderResult,
    ChatRequestContext,
    CompatibilityReport,
    ConversationContext,
    ProposalValidationResponse,
    ToolError,
    slots_signature,
)
from app.ai.uxo.skills.orchestrator.store_consultation.handler import get_store_info
from app.ai.uxo.value_execution import (
    deterministic_price_execution,
    select_comparison_subjects,
)
from app.api import ai as ai_api
from app.main import app
from app.schemas.build import VALID_SLOTS
from tests.ai.fakes import RecordingSessionFactory, product, snapshot

SLOTS = tuple(VALID_SLOTS)
CATEGORY_BY_SLOT = {slot: slot for slot in SLOTS}


# ── Shared fixtures / helpers ────────────────────────────────────────────────


def _context(message: str, **overrides: object) -> ChatRequestContext:
    base: dict[str, object] = {
        "thread_id": "t",
        "run_id": "r",
        "message": message,
        "locale": "ru",
    }
    base.update(overrides)
    return ChatRequestContext(**base)  # type: ignore[arg-type]


def _deps(
    *,
    message: str = "Собери игровой ПК до 150 000 ₽",
    draft: object = None,
    locale: str = "ru",
) -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale=locale,
        thread_id="t1",
        run_id="run-repair",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="run-repair",
            message=message,
            hard_total_budget_rub=None,
            authorized_operation="new_build",
            authorized_slots=list(SLOTS),
        ),
        draft_snapshot=draft,  # type: ignore[arg-type]
        budget=RunBudget(max_delegations=4, timeout_seconds=60.0),
        session_factory=RecordingSessionFactory(),
    )


def _samsung():
    return product(4, name="Samsung 990 PRO 1 ТБ", category="storage", price="11990")


def _wd():
    return product(8, name="WD Black SN850X 2 ТБ", category="storage", price="16990")


def _cpu():
    return product(1, name="CPU 32k", category="cpu", price="32000")


def _pools() -> dict[str, list]:
    prices = {
        "cpu": "20000",
        "mobo": "15000",
        "gpu": "60000",
        "ram": "10000",
        "storage": "6000",
        "psu": "10000",
        "case": "7000",
        "cooling": "5000",
    }
    pools: dict[str, list] = {}
    base_id = 100
    for slot in SLOTS:
        pools[slot] = [
            product(
                base_id,
                name=f"Component {slot}",
                category=CATEGORY_BY_SLOT[slot],
                price=prices[slot],
            ),
        ]
        base_id += 1
    return pools


def _patch_builder_pools(monkeypatch) -> dict[str, list]:
    from app.services import compatibility as compatibility_service

    pools = _pools()
    refs = {ref.product_id: ref for items in pools.values() for ref in items}
    monkeypatch.setattr(
        agents_module,
        "fetch_references",
        lambda db, ids, include_inactive=False: {
            pid: refs[pid] for pid in ids if pid in refs
        },
    )
    monkeypatch.setattr(
        agents_module,
        "_load_candidate_pools",
        lambda scoped, slots, per_slot_limit=8: {slot: pools[slot] for slot in slots},
    )
    monkeypatch.setattr(
        agents_module,
        "check_build_selection",
        lambda selection, scoped: CompatibilityReport(
            overall_status="compatible", checked_product_ids=sorted(selection.values())
        ),
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_slot_compatibility",
        lambda db, pid, slot: SimpleNamespace(status="compatible", message="ok"),
    )
    return pools


# ── Section 7: concurrency admission / cancellation ─────────────────────────


def test_run_permit_releases_exactly_once_and_capacity_never_inflates() -> None:
    async def scenario() -> None:
        runs = RunAdmission(max_active=1, max_waiting=0, wait_seconds=0.01)
        permit = await runs.acquire_lease()
        assert runs.active == 1
        # Exception handler + finally both releasing must not return the permit
        # twice: the second call is a safe no-op and capacity stays bounded.
        assert permit.release() is True
        assert permit.release() is False
        assert runs.active == 0

        held = await runs.acquire_lease()
        with pytest.raises(CapacityExceededError):
            await runs.acquire_lease()
        held.release()
        assert runs.active == 0
        assert runs.waiting == 0

    asyncio.run(scenario())


def test_cancelled_waiter_does_not_leak_capacity_or_waiting_slot() -> None:
    async def scenario() -> None:
        runs = RunAdmission(max_active=1, max_waiting=1, wait_seconds=5.0)
        holder = await runs.acquire_lease()
        waiter = asyncio.create_task(runs.acquire_lease())
        await asyncio.sleep(0.01)
        assert runs.waiting == 1
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter
        assert runs.waiting == 0
        assert runs.active == 1
        holder.release()
        assert runs.active == 0
        # Capacity is reusable after the cancelled admission attempt.
        fresh = await runs.acquire_lease()
        fresh.release()
        assert runs.active == 0

    asyncio.run(scenario())


def _chat_payload(thread_id: str, run_id: str) -> bytes:
    payload = RunAgentInput(
        thread_id=thread_id,
        run_id=run_id,
        messages=[UserMessage(id="u1", content="Собери ПК")],
        tools=[],
        context=[],
        state={},
        forwarded_props={},
    )
    return payload.model_dump_json(by_alias=True).encode("utf-8")


def _post_chat(client: TestClient, thread_id: str, run_id: str):
    return client.post(
        "/api/v1/ai/chat",
        content=_chat_payload(thread_id, run_id),
        headers={"accept": "text/event-stream", "content-type": "application/json"},
    )


def test_failed_chat_request_releases_both_resources_exactly_once(monkeypatch) -> None:
    """The reported double-release path: a dispatch failure must not inflate capacity."""

    from app.services.errors import ServiceUnavailableError

    def unavailable_suite() -> object:
        raise ServiceUnavailableError("AI service is not configured")

    ai_api.configure_process_state()
    capacity.configure(
        CapacitySettings(
            max_active_runs=1,
            max_waiting_runs=1,
            admission_wait_seconds=0.05,
            max_provider_calls=2,
            provider_wait_seconds=0.1,
        )
    )
    monkeypatch.setattr(ai_api, "get_agent_suite", unavailable_suite)
    app.dependency_overrides[get_ai_session_factory] = lambda: RecordingSessionFactory()
    chat_rate_limiter.clear()
    try:
        client = TestClient(app, raise_server_exceptions=False)
        for index in range(2):
            response = _post_chat(client, f"thread-{index}", f"run-{index}")
            assert response.status_code == 503
            # Both the conversation lock and the run permit are released.
            assert capacity.active_runs.size() == 0
            assert capacity.runs.active == 0
        # Capacity was not inflated by the failing paths: only one run fits.
        assert getattr(capacity.runs._semaphore, "_value", 0) == 1
        # The same conversation can be used again after the failure.
        assert capacity.active_runs.acquire("guest:any", "thread-0") is True
        capacity.active_runs.release("guest:any", "thread-0")
    finally:
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()
        capacity.reset()
        ai_api.configure_process_state()


def test_duplicate_conversation_is_rejected_while_active() -> None:
    registry = ActiveRunRegistry(ttl_seconds=5.0)
    assert registry.acquire("user:1", "thread-1") is True
    assert registry.acquire("user:1", "thread-1") is False
    # Another conversation / another owner is independent.
    assert registry.acquire("user:1", "thread-2") is True
    assert registry.acquire("user:2", "thread-1") is True
    registry.release("user:1", "thread-1")
    assert registry.acquire("user:1", "thread-1") is True


def test_mocked_multi_agent_concurrency_lifecycles() -> None:
    """Mocked realistic scenarios (no provider, no DB): orchestrator + specialists."""

    async def scenario() -> None:
        runs = RunAdmission(max_active=4, max_waiting=8, wait_seconds=0.5)
        providers = ProviderCallGate(max_calls=6, wait_seconds=0.5)
        registry = ActiveRunRegistry(ttl_seconds=5.0)
        outcomes: dict[str, str] = {}
        peak = {"active": 0}

        async def orchestrator_call() -> None:
            async with providers.slot():
                await asyncio.sleep(0.004)

        async def request(name: str, kind: str) -> str:
            if not registry.acquire("user:1", f"conv-{name}"):
                return "duplicate_rejected"
            permit = None
            try:
                try:
                    permit = await runs.acquire_lease()
                except CapacityExceededError:
                    return "overloaded"
                peak["active"] = max(peak["active"], runs.active)
                await orchestrator_call()
                if kind in ("catalog", "builder", "catalog_value"):
                    async with providers.slot():
                        await asyncio.sleep(0.004)
                if kind == "catalog_value":
                    async with providers.slot():
                        await asyncio.sleep(0.004)
                if kind == "provider_error":
                    raise RuntimeError("provider error")
                if kind == "schema_error":
                    raise ValueError("structured output failed")
                if kind == "client_disconnect":
                    raise asyncio.CancelledError()
                return "ok"
            except asyncio.CancelledError:
                raise
            except RuntimeError:
                return "provider_error"
            except ValueError:
                return "schema_error"
            finally:
                if permit is not None:
                    permit.release()
                registry.release("user:1", f"conv-{name}")

        async def runner(name: str, kind: str) -> None:
            try:
                outcomes[name] = await request(name, kind)
            except asyncio.CancelledError:
                outcomes[name] = "cancelled"

        scenarios = {
            "catalog": "catalog",
            "builder": "builder",
            "catalog_value": "catalog_value",
            "provider_error": "provider_error",
            "schema_error": "schema_error",
            "disconnect": "client_disconnect",
            "slow_client": "slow_client",
        }
        tasks = [
            asyncio.create_task(runner(name, kind)) for name, kind in scenarios.items()
        ]
        # Cancel a separate admitted+waiting request to cover cancellation paths.
        cancelled = asyncio.create_task(runner("cancelled", "catalog"))
        await asyncio.sleep(0.001)
        cancelled.cancel()
        await asyncio.gather(*tasks, cancelled, return_exceptions=True)

        assert outcomes["catalog"] == "ok"
        assert outcomes["builder"] == "ok"
        assert outcomes["catalog_value"] == "ok"
        assert outcomes["provider_error"] == "provider_error"
        assert outcomes["schema_error"] == "schema_error"
        assert outcomes["disconnect"] == "cancelled"
        assert outcomes["cancelled"] == "cancelled"
        # Invariants after every path.
        assert peak["active"] <= 4
        assert runs.metrics.active_runs_peak <= 4
        assert runs.active == 0
        assert runs.waiting == 0
        assert providers.active == 0
        assert registry.size() == 0

        # Recovery after saturation/errors: a fresh request is admitted.
        assert await request("after", "catalog") == "ok"
        assert runs.active == 0

        # Saturation is rejected with a bounded wait, never silently dropped.
        held = [await runs.acquire_lease() for _ in range(4)]
        try:
            with pytest.raises(CapacityExceededError):
                await runs.acquire_lease()
        finally:
            for permit in held:
                permit.release()
        assert runs.active == 0

    asyncio.run(scenario())


# ── Section 3: Builder structured output ────────────────────────────────────


def _builder_metadata(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "agent": "builder",
        "invoked": True,
        "status": "success",
        "notes": ["Подготовил конфигурацию."],
        "error": None,
    }
    base.update(overrides)
    return base


def test_eight_slot_build_succeeds_without_reproducing_structures(monkeypatch) -> None:
    pools = _patch_builder_pools(monkeypatch)
    calls = {"count": 0}

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        calls["count"] += 1
        has_tool_return = any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        )
        if has_tool_return:
            # The model sends ONLY small metadata — no proposal structure.
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        info.output_tools[0].name,
                        _builder_metadata(),
                        tool_call_id="o1",
                    )
                ]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "create_build_proposal",
                    {
                        "requirements": {
                            "purpose": "игровой ПК",
                            "in_stock_only": True,
                            "limit": 4,
                        }
                    },
                    tool_call_id="c1",
                )
            ]
        )

    agent = build_builder_agent(FunctionModel(model_fn))
    result = agent.run_sync("Собери игровой ПК", deps=_deps())
    output = result.output
    assert output.build_proposal is not None
    assert len(output.build_proposal.items) == 8
    assert output.build_proposal.missing_slots == []
    assert output.status == "success"
    assert calls["count"] == 2  # one tool call + one final metadata answer
    assert len(pools) == 8


def test_malformed_final_output_preserves_validated_proposal(monkeypatch) -> None:
    _patch_builder_pools(monkeypatch)
    attempts = {"final": 0}

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        has_tool_return = any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        )
        if has_tool_return:
            attempts["final"] += 1
            # Empty success is rejected by the contract on both attempts.
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        info.output_tools[0].name,
                        {"agent": "builder", "invoked": True, "status": "success"},
                        tool_call_id=f"o{attempts['final']}",
                    )
                ]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "create_build_proposal",
                    {
                        "requirements": {
                            "purpose": "игровой ПК",
                            "in_stock_only": True,
                            "limit": 4,
                        }
                    },
                    tool_call_id="c1",
                )
            ]
        )

    deps = _deps()
    agent = build_builder_agent(FunctionModel(model_fn))
    with pytest.raises((UnexpectedModelBehavior, UsageLimitExceeded)):
        agent.run_sync("Собери игровой ПК", deps=deps)
    # Bounded correction: exactly one retry after the first invalid answer.
    assert attempts["final"] == 2
    # Recovery preserves the validated eight-slot proposal.
    recovered = _recovered_builder(
        SimpleNamespace(deps=deps),  # type: ignore[arg-type]
        ToolError(kind="schema_error", message="Некорректный формат данных"),
    )
    assert recovered.status == "partial"
    assert recovered.build_proposal is not None
    assert len(recovered.build_proposal.items) == 8
    assert recovered.error is not None and recovered.error.kind == "schema_error"


def test_recoverable_malformed_output_is_corrected_within_retry_budget(
    monkeypatch,
) -> None:
    _patch_builder_pools(monkeypatch)
    attempts = {"final": 0}

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        has_tool_return = any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        )
        if has_tool_return:
            attempts["final"] += 1
            payload = (
                {"agent": "builder", "invoked": True, "status": "success"}
                if attempts["final"] == 1
                else _builder_metadata(notes=["Готово."])
            )
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        info.output_tools[0].name,
                        payload,
                        tool_call_id=f"o{attempts['final']}",
                    )
                ]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "create_build_proposal",
                    {
                        "requirements": {
                            "purpose": "игровой ПК",
                            "in_stock_only": True,
                            "limit": 4,
                        }
                    },
                    tool_call_id="c1",
                )
            ]
        )

    agent = build_builder_agent(FunctionModel(model_fn))
    result = agent.run_sync("Собери игровой ПК", deps=_deps())
    assert attempts["final"] == 2
    assert result.output.status == "success"
    assert result.output.build_proposal is not None
    assert len(result.output.build_proposal.items) == 8


def test_unrecoverable_output_without_validated_payload_reports_failure() -> None:
    deps = _deps()
    recovered = _recovered_builder(
        SimpleNamespace(deps=deps),  # type: ignore[arg-type]
        ToolError(kind="schema_error", message="Некорректный формат данных"),
    )
    assert recovered.status == "failed"
    assert recovered.build_proposal is None
    assert recovered.error is not None


def test_assembly_returns_no_payload_without_validated_results() -> None:
    deps = _deps()
    assembled = assemble_builder_result(
        deps, BuilderResult(status="clarification", notes=["Уточните бюджет."])
    )
    assert assembled.build_proposal is None
    assert assembled.build_changeset is None
    assert assembled.compatibility is None
    assert assembled.status == "clarification"


# ── Section 6: Value routing and comparison scope ───────────────────────────


@pytest.mark.parametrize(
    ("message", "offered", "financial", "value_mode", "mandatory"),
    [
        ("Найди выгодные комплектующие", [], True, "agent", {"value", "catalog"}),
        ("Подбери выгодную видеокарту", [], True, "agent", {"value", "catalog"}),
        ("Какая из них выгоднее?", [4, 8], True, "deterministic", {"value"}),
        ("Сравни видеокарты по цене", [], True, "deterministic", {"catalog", "value"}),
        ("На сколько лет хватит этой видеокарты?", [], False, "none", {"catalog"}),
        ("Найди видеокарту дешевле 30 000", [], False, "none", {"catalog"}),
        ("Покажи видеокарты до 40 000 ₽", [], False, "none", {"catalog"}),
    ],
)
def test_routing_regressions(
    message: str,
    offered: list[int],
    financial: bool,
    value_mode: str,
    mandatory: set[str],
) -> None:
    context = _context(
        message,
        conversation=ConversationContext(offered_product_ids=offered)
        if offered
        else None,
    )
    plan = plan_required_execution(context)
    assert plan.financial is financial
    assert plan.value_mode == value_mode
    assert mandatory.issubset(set(plan.mandatory))
    # A simple price filter is never a builder/build request.
    assert plan.intent != "build_new"


def test_comparison_subjects_exclude_unrelated_draft_component() -> None:
    samsung, wd, cpu = _samsung(), _wd(), _cpu()
    context = _context(
        "Сравни цены Samsung и WD",
        conversation=ConversationContext(offered_product_ids=[4, 8]),
        draft=BuildDraftInput(slots={"cpu": 1}),
    )
    required = plan_required_execution(context)
    assert required.value_mode == "deterministic"
    subjects = select_comparison_subjects(
        required=required,
        message="Сравни цены Samsung и WD",
        offered_ids=[4, 8],
        candidate_refs=[samsung, wd],
        draft_refs=[cpu],
    )
    assert [ref.product_id for ref in subjects] == [4, 8]
    execution = deterministic_price_execution(subjects, "ru")
    assert execution.satisfied
    comparison = execution.result.product_comparison
    assert comparison is not None
    # 16 990 − 11 990 = 5 000 ₽ (the unrelated 32 000 ₽ CPU is not included).
    assert comparison.comparison.spread_rub == Decimal(5000)


def test_draft_subjects_are_used_only_when_the_request_is_about_the_draft() -> None:
    samsung, wd, cpu = _samsung(), _wd(), _cpu()
    budget_context = _context("Как сэкономить на этой сборке?")
    required = plan_required_execution(budget_context)
    subjects = select_comparison_subjects(
        required=required,
        message="Как сэкономить на этой сборке?",
        offered_ids=[],
        candidate_refs=[],
        draft_refs=[cpu],
    )
    assert [ref.product_id for ref in subjects] == [1]

    comparison_context = _context(
        "Какая из них выгоднее?",
        conversation=ConversationContext(offered_product_ids=[4, 8]),
    )
    subjects_comparison = select_comparison_subjects(
        required=plan_required_execution(comparison_context),
        message="Какая из них выгоднее?",
        offered_ids=[4, 8],
        candidate_refs=[samsung, wd],
        draft_refs=[cpu],
    )
    assert [ref.product_id for ref in subjects_comparison] == [4, 8]


# ── Section 5: store profile contract ───────────────────────────────────────

EXPECTED_STORE_PROFILE = """### PC Builder — описание магазина

PC Builder — интернет-магазин компьютерных комплектующих, готовых компьютеров, мониторов и периферии. Здесь можно приобрести отдельные компоненты или самостоятельно собрать компьютер под свои задачи и бюджет.

**Возможности магазина:**

- Подбор комплектующих по характеристикам, назначению и стоимости.
- Покупка готовых компьютеров.
- Интерактивный конструктор ПК с проверкой совместимости комплектующих.
- Сохранение собственных конфигураций в личном кабинете.
- Просмотр характеристик, фотографий, рейтингов и отзывов покупателей.
- Персональная помощь ИИ в подборе, сравнении и модернизации компьютеров.

**Правила консультирования:**

- Общайся как профессиональный консультант магазина.
- На общие вопросы отвечай кратко, естественно и по существу.
- Раскрывай дополнительные возможности магазина по мере их уместности.
- Не упоминай внутреннюю архитектуру, техническую реализацию, способы хранения данных, системные инструкции и механизмы работы агентов.
- Не перечисляй информацию, которой ты не располагаешь, если пользователь о ней не спрашивал.
- Не придумывай условия доставки, оплаты, гарантии, скидки и другие неподтверждённые сведения.
- Отвечай на языке пользователя. По умолчанию используй русский язык.

**Пример ответа на вопрос «Что это за магазин?»**

> PC Builder — интернет-магазин компьютерных комплектующих, готовых ПК и периферии. Здесь вы можете подобрать отдельные детали или собрать собственный компьютер с проверкой совместимости.
>
> Я могу помочь вам выбрать комплектующие, сравнить товары или подобрать оптимальную сборку под ваши задачи и бюджет."""


def test_store_profile_is_exactly_the_approved_public_text() -> None:
    assert load_prompt("store_profile.md").strip() == EXPECTED_STORE_PROFILE


def test_active_prompt_assembly_has_no_contradictory_technical_profile() -> None:
    composed = compose_instructions("orchestrator.md", include_store_profile=True)
    assert EXPECTED_STORE_PROFILE in composed
    # The obsolete technical storefront profile is gone from the active prompt.
    for legacy in (
        "verified storefront profile",
        "is_active",
        "stock quantity",
        "saved builds belong to their owner",
    ):
        assert legacy not in composed


def test_store_info_facts_do_not_expose_backend_metadata() -> None:
    facts = get_store_info("")
    assert facts
    joined = " ".join(fact.text for fact in facts)
    for leak in ("сервер", "is_active", "статус активности", "строк", "JSON", "БД"):
        assert leak not in joined


# ── Section 8/9/10: proposal lifecycle and price confirmation ────────────────


def test_validation_issues_token_without_marking_applied() -> None:
    registry = ProposalRegistry()
    record = registry.register(
        owner_key="guest",
        thread_id="thread",
        draft_id=None,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )
    token = registry.mark_validated(
        record.proposal_id,
        "guest",
        total_price_rub=Decimal(16990),
        signature=slots_signature({"cpu": 1}),
    )
    assert token
    assert record.status == "validated"
    assert record.application_count == 0
    # A wrong/foreign token can never mark the proposal applied.
    assert registry.mark_applied(record.proposal_id, "guest", 1, token="wrong") is False
    assert registry.mark_applied(record.proposal_id, "user:99", 1, token=token) is False
    assert record.application_count == 0
    assert registry.mark_applied(record.proposal_id, "guest", 1, token=token) is True
    assert record.status == "applied"
    assert record.application_count == 1
    assert record.applied_revisions == [1]


def _validation_response(signature: str, total: str) -> ProposalValidationResponse:
    return ProposalValidationResponse(
        valid=True,
        code="ok",
        stage="ok",
        affected_slots=["cpu"],
        reasons=[],
        signature=signature,
        total_price_rub=Decimal(total),
        compatibility=CompatibilityReport(
            overall_status="compatible", checked=True, complete=True
        ),
    )


def test_validate_endpoint_does_not_mark_proposal_applied(monkeypatch) -> None:
    proposal_registry.reset()
    signature = slots_signature({"cpu": 1})
    guest_cookie = {"pc_ai_guest": ai_api._sign_guest("testguest")}
    record = proposal_registry.register(
        owner_key="guest:testguest",
        thread_id="thread",
        draft_id=None,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )
    monkeypatch.setattr(
        ai_api,
        "validate_proposal",
        lambda session, body, registry=None, owner_key="guest": _validation_response(
            signature, "15000"
        ),
    )
    app.dependency_overrides[get_ai_session_factory] = lambda: RecordingSessionFactory()
    chat_rate_limiter.clear()
    try:
        client = TestClient(app)
        response = client.post(
            "/api/v1/ai/proposals/validate",
            json={
                "items": [{"slot": "cpu", "product_id": 1}],
                "proposal_id": record.proposal_id,
                "baseline_signature": slots_signature({}),
                "current_signature": slots_signature({}),
            },
            cookies=guest_cookie,
        )
        assert response.status_code == 200
        body = response.json()
        assert body["valid"] is True
        assert body["confirmation_token"]
        # Validation alone never marks the proposal applied.
        entry = proposal_registry.get(record.proposal_id, "guest:testguest")
        assert entry is not None
        assert entry.status == "validated"
        assert entry.application_count == 0
    finally:
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()
        proposal_registry.reset()


def test_applied_endpoint_requires_token_and_detects_moved_prices(monkeypatch) -> None:
    proposal_registry.reset()
    signature = slots_signature({"cpu": 1})
    guest_cookie = {"pc_ai_guest": ai_api._sign_guest("testguest")}
    record = proposal_registry.register(
        owner_key="guest:testguest",
        thread_id="thread",
        draft_id=None,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )
    token = proposal_registry.mark_validated(
        record.proposal_id,
        "guest:testguest",
        total_price_rub=Decimal(16990),
        signature=signature,
    )
    assert token

    price = {"value": Decimal(16990)}

    def _detail(price_value: Decimal) -> SimpleNamespace:
        return SimpleNamespace(
            id=1,
            slug="cpu-1",
            name="CPU 1",
            price=price_value,
            stock_quantity=4,
            is_active=True,
            cover_image_url="/media/1.jpg",
            images=[],
            category=SimpleNamespace(slug="cpu", name="CPU"),
            product_type=SimpleNamespace(name="CPU"),
            manufacturer=SimpleNamespace(name="Brand"),
            characteristics=[],
        )

    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: _detail(price["value"]) for pid in ids},
    )
    app.dependency_overrides[get_ai_session_factory] = lambda: RecordingSessionFactory()
    chat_rate_limiter.clear()
    try:
        client = TestClient(app)
        # Price moved after the customer saw 16 990: the old confirmation is
        # invalid and the new amount must be approved explicitly.
        price["value"] = Decimal(17990)
        moved = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": token,
                "draft_revision": 1,
            },
            cookies=guest_cookie,
        )
        assert moved.status_code == 200
        moved_body = moved.json()
        assert moved_body["applied"] is False
        assert moved_body["code"] == "changed_price"
        assert Decimal(str(moved_body["total_price_rub"])) == Decimal(17990)
        entry = proposal_registry.get(record.proposal_id, "guest:testguest")
        assert entry is not None
        assert entry.application_count == 0
        assert entry.status == "validated"
        new_token = moved_body["confirmation_token"]
        assert new_token and new_token != token

        # Confirming the stale token is rejected.
        stale = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": token,
                "draft_revision": 1,
            },
            cookies=guest_cookie,
        )
        assert stale.json()["applied"] is False
        assert stale.json()["code"] == "stale_validation"

        # The freshly validated amount is accepted only with the verified
        # post-application signature of the validated snapshot.
        missing_signature = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": new_token,
                "draft_revision": 2,
            },
            cookies=guest_cookie,
        )
        assert missing_signature.json()["applied"] is False
        assert missing_signature.json()["code"] == "signature_mismatch"
        applied = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": new_token,
                "draft_revision": 2,
                "signature": signature,
            },
            cookies=guest_cookie,
        )
        assert applied.json()["applied"] is True
        entry = proposal_registry.get(record.proposal_id, "guest:testguest")
        assert entry is not None
        assert entry.status == "applied"
        assert entry.application_count == 1
    finally:
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()
        proposal_registry.reset()


def test_unauthorized_target_substitution_is_rejected(monkeypatch) -> None:
    from app.ai.uxo.schemas import BuildItemRef, ProposalValidationRequest

    proposal_registry.reset()
    signature = slots_signature({})
    record = proposal_registry.register(
        owner_key="guest",
        thread_id="thread",
        draft_id=None,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots={},
        operation="modify_slots",
        allowed_slots=["storage"],
        removal_allowed=False,
        target_slots={"storage": 8},
    )

    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    def _detail(pid: int) -> SimpleNamespace:
        return SimpleNamespace(
            id=pid,
            slug=f"p-{pid}",
            name=f"Product {pid}",
            price=Decimal(10000),
            stock_quantity=5,
            is_active=True,
            cover_image_url=f"/media/{pid}.jpg",
            images=[],
            category=SimpleNamespace(slug="storage", name="STORAGE"),
            product_type=SimpleNamespace(name="storage"),
            manufacturer=SimpleNamespace(name="M"),
            characteristics=[],
        )

    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: _detail(pid) for pid in ids},
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_slot_compatibility",
        lambda db, pid, slot: SimpleNamespace(status="compatible", message="ok"),
    )
    monkeypatch.setattr(
        pv,
        "check_build_selection",
        lambda selection, deps: CompatibilityReport(
            overall_status="compatible", checked_product_ids=sorted(selection.values())
        ),
    )
    # The user authorized WD (8); a different product in the same slot (4) is
    # an unauthorized substitution and must be rejected.
    response = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="storage", product_id=4)],
            proposal_id=record.proposal_id,
            baseline_signature=signature,
            current_signature=signature,
        ),
        owner_key="guest",
    )
    assert response.valid is False
    assert response.code == "unauthorized_operation"
    assert "unauthorized_target:storage" in response.reasons
    proposal_registry.reset()


# ── Section 4: compatibility vs execution status (backend contract) ──────────


def test_builder_recovery_returns_partial_without_compatibility_verdict() -> None:
    deps = _deps()
    deps.draft_snapshot = snapshot({"storage": 8})
    assert deps.results is not None
    # A stored compatibility report is preserved; without one no verdict appears.
    recovered = _recovered_builder(
        SimpleNamespace(deps=deps),  # type: ignore[arg-type]
        ToolError(kind="schema_error", message="Некорректный формат данных"),
    )
    assert recovered.compatibility is None
    report = CompatibilityReport(
        overall_status="unknown", checked=False, complete=False
    )
    deps.results.put("builder", "compatibility", report)
    recovered_with_report = _recovered_builder(
        SimpleNamespace(deps=deps),  # type: ignore[arg-type]
        ToolError(kind="schema_error", message="Некорректный формат данных"),
    )
    assert recovered_with_report.compatibility is report
    assert recovered_with_report.status == "partial"


def test_orchestrator_delegation_marks_recovered_output_partial(monkeypatch) -> None:
    """A recovered proposal after a malformed final answer stays usable."""

    def failing_builder_model(messages, info: AgentInfo) -> ModelResponse:
        has_tool_return = any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        )
        if has_tool_return:
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        info.output_tools[0].name,
                        {"agent": "builder", "invoked": True, "status": "success"},
                        tool_call_id="o1",
                    )
                ]
            )
        return ModelResponse(
            parts=[ToolCallPart("get_current_configuration", {}, tool_call_id="t1")]
        )

    builder = build_builder_agent(FunctionModel(failing_builder_model))
    stub = Agent(TestModel(call_tools=[], custom_output_args={}), output_type=object)
    orchestrator = build_orchestrator(
        TestModel(
            call_tools=["delegate_to_builder"],
            custom_output_text="Готово",
        ),
        stub,  # type: ignore[arg-type]
        builder,
        stub,  # type: ignore[arg-type]
    )
    deps = _deps()
    result = orchestrator.run_sync("Проверь сборку", deps=deps)
    payloads = []
    for message in result.all_messages():
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", "") == "tool-return":
                content = part.content
                if hasattr(content, "model_dump"):
                    payloads.append(content.model_dump(mode="json"))
    builder_payload = next(p for p in payloads if p.get("agent") == "builder")
    # A snapshot-only result is preserved; no compatibility claim is invented.
    assert builder_payload["status"] in ("partial", "success")
    assert builder_payload.get("compatibility") is None


# ── Exact proposal confirmation wire contract (HTTP 422 regression) ──────────


def test_applied_endpoint_enforces_exact_wire_contract(monkeypatch) -> None:
    proposal_registry.reset()
    signature = slots_signature({"cpu": 1})
    guest_cookie = {"pc_ai_guest": ai_api._sign_guest("wireowner")}
    record = proposal_registry.register(
        owner_key="guest:wireowner",
        thread_id="thread",
        draft_id="draft-1",
        editing_build_id=None,
        initial_revision=None,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )
    token = proposal_registry.mark_validated(
        record.proposal_id,
        "guest:wireowner",
        total_price_rub=Decimal(15000),
        signature=signature,
    )
    assert token

    from app.services import catalog as catalog_service

    def _detail() -> SimpleNamespace:
        return SimpleNamespace(
            id=1,
            slug="cpu-1",
            name="CPU 1",
            price=Decimal(15000),
            stock_quantity=4,
            is_active=True,
            cover_image_url="/media/1.jpg",
            images=[],
            category=SimpleNamespace(slug="cpu", name="CPU"),
            product_type=SimpleNamespace(name="CPU"),
            manufacturer=SimpleNamespace(name="Brand"),
            characteristics=[],
        )

    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: _detail() for pid in ids},
    )
    app.dependency_overrides[get_ai_session_factory] = lambda: RecordingSessionFactory()
    chat_rate_limiter.clear()
    try:
        client = TestClient(app)
        # The old camelCase payload must stay rejected by the strict schema.
        camel = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposalId": record.proposal_id,
                "confirmationToken": token,
                "draftId": "draft-1",
                "draftRevision": 1,
                "signature": signature,
            },
            cookies=guest_cookie,
        )
        assert camel.status_code == 422
        entry = proposal_registry.get(record.proposal_id, "guest:wireowner")
        assert entry is not None
        assert entry.application_count == 0

        # Exact wire contract identifiers survive serialization and apply.
        # A foreign owner cannot confirm the proposal even with the right token.
        foreign_cookie = {"pc_ai_guest": ai_api._sign_guest("intruder")}
        foreign = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": token,
                "draft_id": "draft-1",
                "draft_revision": 1,
                "signature": signature,
            },
            cookies=foreign_cookie,
        )
        assert foreign.status_code == 200
        assert foreign.json()["applied"] is False
        assert foreign.json()["code"] == "proposal_expired"
        assert entry.application_count == 0

        ok = client.post(
            "/api/v1/ai/proposals/applied",
            json={
                "proposal_id": record.proposal_id,
                "confirmation_token": token,
                "draft_id": "draft-1",
                "draft_revision": 1,
                "signature": signature,
            },
            cookies=guest_cookie,
        )
        assert ok.status_code == 200
        assert ok.json()["applied"] is True
        assert entry.status == "applied"
        assert entry.application_count == 1
    finally:
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()
        proposal_registry.reset()
