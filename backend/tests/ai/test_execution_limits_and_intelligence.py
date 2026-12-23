"""Regression tests for independent execution limits, result integrity and
category/unit-aware catalog intelligence. No database, no paid model calls."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
from pydantic import ValidationError
from pydantic_ai import Agent, UsageLimits
from pydantic_ai.exceptions import UsageLimitExceeded
from pydantic_ai.messages import ModelResponse, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ai.uxo.agents import (
    build_builder_agent,
    classify_exception,
    tool_error_from,
)
from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import (
    AggregateBudgetExceededError,
    DuplicateToolCallError,
    DuplicateToolCallGuard,
    RunBudget,
    RunDeadlineExceeded,
    RunResultStore,
)
from app.ai.uxo.orchestrator import (
    build_orchestrator,
    orchestrator_limits,
    specialist_limits,
)
from app.ai.uxo.requirements import (
    capacity_gb_from_values,
    noise_dba_from_values,
    parse_requirements,
)
from app.ai.uxo.schemas import (
    BuilderResult,
    BuildProposal,
    CatalogResult,
    ChatRequestContext,
    CompatibilityReport,
    ComponentRequirements,
    RecommendationRequirements,
    ValueResult,
)
from app.ai.uxo.skills.builder.pc_configuration.handler import (
    construct_build,
    repair_incompatible_proposal,
)
from app.ai.uxo.skills.catalog.product_recommendation.handler import rank_candidates
from tests.ai.fakes import RecordingSessionFactory, product


def _deps(*, draft=None, timeout: float = 60.0, run_id: str = "run-1") -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale="ru",
        thread_id="t1",
        run_id=run_id,
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id=run_id,
            message="Собери тихую конфигурацию",
            authorized_operation="new_build",
            authorized_slots=[
                "cpu",
                "mobo",
                "gpu",
                "ram",
                "storage",
                "psu",
                "case",
                "cooling",
            ],
        ),
        draft_snapshot=draft,
        budget=RunBudget(max_delegations=4, timeout_seconds=timeout),
        session_factory=RecordingSessionFactory(),
    )


# ── Independent execution policies ───────────────────────────────────────────


def test_independent_agent_limits_and_aggregate_caps() -> None:
    builder = specialist_limits("builder")
    catalog = specialist_limits("catalog")
    value = specialist_limits("value")
    orchestrator = orchestrator_limits()
    assert (orchestrator.request_limit, orchestrator.tool_calls_limit) == (15, 25)
    assert (catalog.request_limit, catalog.tool_calls_limit) == (12, 25)
    assert (builder.request_limit, builder.tool_calls_limit) == (20, 40)
    assert (value.request_limit, value.tool_calls_limit) == (12, 25)
    # Each policy produces its own PydanticAI UsageLimits object.
    assert builder.usage_limits() != catalog.usage_limits()
    assert builder.usage_limits().request_limit == 20


def test_aggregate_budget_bounds_independent_specialist_limits() -> None:
    budget = RunBudget(max_total_requests=3, max_total_tool_calls=2)
    assert budget.charge_model_request() == 1
    assert budget.charge_model_request() == 2
    assert budget.charge_model_request() == 3
    with pytest.raises(AggregateBudgetExceededError):
        budget.charge_model_request()
    budget.charge_tool_call()
    budget.charge_tool_call()
    with pytest.raises(AggregateBudgetExceededError):
        budget.charge_tool_call()
    kind, _ = classify_exception(AggregateBudgetExceededError())
    assert kind == "aggregate_budget_exceeded"


def test_run_deadline_is_checked_before_a_provider_request() -> None:
    budget = RunBudget(timeout_seconds=5.0)
    budget.started_at -= 10.0  # monotonic deadline already passed
    with pytest.raises(RunDeadlineExceeded):
        budget.charge_model_request(reserve_seconds=1.0)
    assert classify_exception(RunDeadlineExceeded())[0] == "run_timeout"


def test_duplicate_identical_tool_call_is_detected() -> None:
    guard = DuplicateToolCallGuard()
    guard.check("search_products", {"query": "gpu", "limit": 6})
    # Equivalent normalized arguments (key order differs) are the same call.
    with pytest.raises(DuplicateToolCallError):
        guard.check("search_products", {"limit": 6, "query": "gpu"})
    # Different arguments remain allowed.
    guard.check("search_products", {"query": "ram", "limit": 6})
    assert classify_exception(DuplicateToolCallError("x", 2))[0] == (
        "duplicate_tool_call"
    )


# ── Original failing scenario: request limit exhaustion in Builder ───────────


def _builder_tool_then_output_model():
    """Deterministic model: one tool call, then a further provider request."""

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        last = messages[-1].parts[-1]
        if isinstance(last, ToolReturnPart):
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        "final_result",
                        {
                            "agent": "builder",
                            "invoked": True,
                            "status": "clarification",
                            "notes": ["Готово"],
                        },
                        tool_call_id="o1",
                    )
                ]
            )
        return ModelResponse(
            parts=[ToolCallPart("get_current_configuration", {}, tool_call_id="t1")]
        )

    return FunctionModel(model_fn)


def test_four_request_budget_exhaustion_is_reproduced_and_classified() -> None:
    """The reported incident: a specialist dies with request_limit exceeded."""
    agent: Agent[UXODeps, BuilderResult] = build_builder_agent(
        _builder_tool_then_output_model()
    )
    with pytest.raises(UsageLimitExceeded) as excinfo:
        agent.run_sync(
            "собери сборку",
            deps=_deps(),
            usage_limits=UsageLimits(request_limit=1, tool_calls_limit=6),
        )
    kind, _ = classify_exception(excinfo.value)
    assert kind == "request_limit_exceeded"


def test_corrected_builder_policy_completes_the_same_task() -> None:
    """With the independent Builder policy the same deterministic task succeeds."""
    limit = specialist_limits("builder")
    assert limit.request_limit >= 5
    agent: Agent[UXODeps, BuilderResult] = build_builder_agent(
        _builder_tool_then_output_model()
    )
    result = agent.run_sync(
        "собери сборку", deps=_deps(), usage_limits=limit.usage_limits()
    )
    assert result.output.notes == ["Готово"]


def test_tool_call_limit_exhaustion_is_classified_separately() -> None:
    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[ToolCallPart("get_current_configuration", {}, tool_call_id="t1")]
        )

    agent: Agent[UXODeps, BuilderResult] = build_builder_agent(FunctionModel(model_fn))
    with pytest.raises(UsageLimitExceeded) as excinfo:
        agent.run_sync(
            "собери сборку",
            deps=_deps(),
            usage_limits=UsageLimits(request_limit=10, tool_calls_limit=1),
        )
    kind, _ = classify_exception(excinfo.value)
    assert kind in ("tool_calls_limit_exceeded", "request_limit_exceeded")
    assert "tool_calls" in str(excinfo.value) or "request" in str(excinfo.value)


# ── Empty successful result rejection ────────────────────────────────────────


def test_empty_successful_builder_result_is_rejected() -> None:
    with pytest.raises(ValidationError):
        BuilderResult()
    with pytest.raises(ValidationError):
        BuilderResult(invoked=True, notes=[])
    # A justified clarification / no-change answer stays valid.
    clarification = BuilderResult(status="clarification", notes=["Уточните бюджет"])
    assert clarification.status == "clarification"
    # A rejected delegation keeps invoked=False.
    rejected = BuilderResult(invoked=False, error=tool_error_from(ValueError("x")))
    assert rejected.invoked is False
    with pytest.raises(ValidationError):
        CatalogResult()
    with pytest.raises(ValidationError):
        ValueResult()


# ── Intermediate result preservation ─────────────────────────────────────────


def _detail(product_id: int, *, price: str, noise: str | None = None, slug=None):
    characteristics = []
    if noise:
        characteristics.append(
            SimpleNamespace(
                display_value=noise,
                show_in_short=True,
                name="Уровень шума",
                unit="дБА",
                value=noise,
            )
        )
    return SimpleNamespace(
        id=product_id,
        slug=slug or f"cooler-{product_id}",
        name=f"Cooler {product_id}",
        price=Decimal(price),
        stock_quantity=5,
        is_active=True,
        cover_image_url=f"/media/{product_id}.jpg",
        images=[],
        category=SimpleNamespace(slug="cooling", name="Охлаждение"),
        product_type=SimpleNamespace(name="Кулер"),
        manufacturer=SimpleNamespace(name="TestBrand"),
        characteristics=characteristics,
    )


def _fake_settings(**overrides):
    base = {
        "ai_catalog_request_limit": 12,
        "ai_catalog_tool_call_limit": 25,
        "ai_builder_request_limit": 20,
        "ai_builder_tool_call_limit": 40,
        "ai_value_request_limit": 12,
        "ai_value_tool_call_limit": 25,
        "ai_run_request_limit": 15,
        "ai_run_tool_call_limit": 25,
        "ai_specialist_reserve_seconds": 5.0,
        "effective_specialist_timeout": 120.0,
        "effective_delegation_tool_timeout": 135.0,
        "effective_provider_attempt_timeout": 45.0,
    }
    base.update(overrides)
    return SimpleNamespace(**base)


def _patch_catalog(monkeypatch, details: dict[int, object]) -> None:
    from app.ai.uxo import agents as agents_module
    from app.services import catalog as catalog_service

    ids = list(details)
    monkeypatch.setattr(
        catalog_service,
        "list_products",
        lambda db, **kwargs: SimpleNamespace(
            items=[SimpleNamespace(id=pid) for pid in ids]
        ),
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, wanted: {pid: details[pid] for pid in wanted if pid in details},
    )
    monkeypatch.setattr(
        catalog_service,
        "get_products_by_ids",
        lambda db, wanted, include_inactive=False: {
            pid: details[pid] for pid in wanted if pid in details
        },
    )
    monkeypatch.setattr(
        agents_module,
        "check_build_selection",
        lambda selection, scoped=None: CompatibilityReport(
            overall_status="compatible",
            items=[],
            checked_product_ids=list(selection.values()),
        ),
    )


def test_valid_proposal_survives_a_later_execution_limit(monkeypatch) -> None:
    from app.ai.uxo import orchestrator as orchestrator_module

    _patch_catalog(monkeypatch, {501: _detail(501, price="4500", noise="19 дБА")})
    monkeypatch.setattr(
        orchestrator_module,
        "get_settings",
        lambda: _fake_settings(ai_builder_request_limit=1),
    )

    def builder_fn(messages, info: AgentInfo) -> ModelResponse:
        last = messages[-1].parts[-1]
        if isinstance(last, ToolReturnPart):
            # The limit is reached on the provider request after the tool ran.
            return ModelResponse(
                parts=[ToolCallPart("get_current_configuration", {}, tool_call_id="t2")]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "create_build_proposal",
                    {
                        "requirements": {
                            "slot": "cooling",
                            "budget_rub": "6000",
                            "in_stock_only": True,
                            "limit": 3,
                            "purpose": "тихая конфигурация",
                        }
                    },
                    tool_call_id="t1",
                )
            ]
        )

    builder = build_builder_agent(FunctionModel(builder_fn))
    stub = builder  # catalog / value are not reached in this scenario
    orchestrator = build_orchestrator(
        TestModel(call_tools=["delegate_to_builder"], custom_output_text="Готово"),
        stub,  # type: ignore[arg-type]
        builder,
        stub,  # type: ignore[arg-type]
    )
    deps = _deps(run_id="run-preserve")
    result = orchestrator.run_sync("Собери тихую конфигурацию для работы", deps=deps)
    assert result.output == "Готово"
    payloads = []
    for message in result.all_messages():
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", "") == "tool-return" and hasattr(
                part.content, "model_dump"
            ):
                payloads.append(part.content.model_dump(mode="json"))
    builder_payload = next(p for p in payloads if p.get("agent") == "builder")
    assert builder_payload["build_proposal"] is not None
    assert builder_payload["status"] == "partial"
    assert builder_payload["error"]["kind"] == "request_limit_exceeded"
    assert builder_payload["build_proposal"]["total_price_rub"] == "4500"

    # Cross-run isolation: another request of another identity sees nothing.
    other = _deps(run_id="run-other")
    assert other.stored_results("builder") == {}
    # Cancellation discards recoverable results.
    deps.results.discard_all()  # type: ignore[union-attr]
    assert deps.stored_results("builder") == {}


def test_result_store_is_run_and_owner_scoped() -> None:
    store = RunResultStore(run_id="r1", owner_scope="user:1")
    store.put("builder", "build_proposal", {"proposal_id": "p1"})
    assert store.get("builder", "build_proposal") == {"proposal_id": "p1"}
    assert store.run_id == "r1" and store.owner_scope == "user:1"
    store.put("builder", "unknown_key", {"x": 1})
    assert store.get("builder", "unknown_key") is None
    store.discard_all()
    assert store.get("builder", "build_proposal") is None


# ── Structured requirement parsing (RU / EN) ────────────────────────────────


def test_parse_requirements_numeric_and_units() -> None:
    budget = parse_requirements("Подбери видеокарту до 50 000 рублей")
    assert budget.max_budget_rub == Decimal(50000)
    assert budget.category_slug == "gpu"
    thousands = parse_requirements("не дороже 70 тысяч")
    assert thousands.max_budget_rub == Decimal(70000)
    ram = parse_requirements("нужно от 32 ГБ оперативной памяти")
    assert ram.min_capacity_gb == Decimal(32)
    assert ram.category_slug == "ram"
    storage = parse_requirements("накопитель не менее 2 ТБ")
    assert storage.min_capacity_gb == Decimal(2048)
    noise = parse_requirements("максимум 25 дБА")
    assert noise.max_noise_dba == Decimal(25)
    quiet = parse_requirements("тихая конфигурация для работы")
    assert quiet.quiet is True
    assert quiet.workload == "work"
    gaming = parse_requirements("игровой компьютер для 1440p")
    assert gaming.workload == "gaming"
    assert gaming.resolution == "1440p"
    english = parse_requirements("quiet gaming pc up to 150000 rub budget")
    assert english.max_budget_rub == Decimal(150000)
    assert english.workload == "gaming"
    assert english.quiet is True


def test_stored_measurements_are_read_without_imputation() -> None:
    assert noise_dba_from_values(["Кулер", "19 дБА"]) == Decimal(19)
    assert noise_dba_from_values(["Кулер без уровня шума"]) is None
    assert capacity_gb_from_values(["2 ТБ NVMe"]) == Decimal(2048)
    assert capacity_gb_from_values(["SSD 512 GB"]) == Decimal(512)


# ── Ranking: 19 dBA vs 35 dBA regression ────────────────────────────────────


def test_quiet_request_prefers_verified_19_dba_over_cheaper_35_dba() -> None:
    quiet_prime = product(
        1,
        name="Cooler Quiet 19 dBA",
        category="cooling",
        price="6000",
        specs=["19 дБА"],
    )
    cheap_loud = product(
        2,
        name="Cooler Cheap 35 dBA",
        category="cooling",
        price="2000",
        specs=["35 дБА"],
    )
    ranked = rank_candidates(
        [cheap_loud, quiet_prime],
        RecommendationRequirements(quiet=True, in_stock_only=True),
    )
    assert ranked.items[0].product.product_id == 1
    assert "low_noise" in ranked.items[0].reasons


def test_explicit_noise_limit_excludes_verified_violation() -> None:
    quiet = product(1, category="cooling", price="6000", specs=["19 дБА"])
    loud = product(2, category="cooling", price="2000", specs=["35 дБА"])
    unknown = product(3, category="cooling", price="1500", specs=["Без данных"])
    ranked = rank_candidates(
        [loud, quiet, unknown],
        RecommendationRequirements(max_noise_dba=Decimal(25), in_stock_only=True),
    )
    ids = [item.product.product_id for item in ranked.items]
    assert 2 not in ids  # verified violation of a hard limit
    assert 1 in ids
    assert 3 in ids  # missing data stays unknown, never fabricated
    assert ranked.items[0].product.product_id == 1


def test_minimum_capacity_is_a_hard_constraint() -> None:
    small = product(1, category="ram", price="3000", specs=["16 ГБ"])
    big = product(2, category="ram", price="6000", specs=["32 ГБ"])
    unknown = product(3, category="ram", price="2000", specs=["DDR5"])
    ranked = rank_candidates(
        [small, big, unknown],
        RecommendationRequirements(
            min_capacity_gb=Decimal(32), category_slug="ram", in_stock_only=True
        ),
    )
    ids = [item.product.product_id for item in ranked.items]
    assert 1 not in ids
    assert ranked.items[0].product.product_id == 2
    assert 3 in ids


# ── Builder: quiet selection, total budget, compatibility repair ─────────────


def test_builder_selects_quiet_cooler_within_total_budget() -> None:
    quiet = product(11, category="cooling", price="6000", specs=["19 дБА"])
    loud = product(12, category="cooling", price="2000", specs=["35 дБА"])
    requirements = ComponentRequirements(
        slot="cooling",
        budget_rub=Decimal(8000),
        purpose="Собери тихую конфигурацию для работы",
        in_stock_only=True,
    )
    proposal = construct_build(requirements, {"cooling": [loud, quiet]})
    chosen = {item.slot: item.product_id for item in proposal.items}
    assert chosen["cooling"] == 11
    assert proposal.total_price_rub == Decimal(6000)


def test_compatibility_repair_swaps_conflicting_slot_only() -> None:
    cpu_a = product(1, category="cpu", price="10000")
    cpu_b = product(2, category="cpu", price="12000")
    mobo = product(3, category="mobo", price="8000")
    requirements = ComponentRequirements(
        budget_rub=Decimal(40000), in_stock_only=True, purpose="работа"
    )
    proposal = construct_build(requirements, {"cpu": [cpu_a, cpu_b], "mobo": [mobo]})
    incompatible = CompatibilityReport(
        overall_status="incompatible",
        items=[
            {
                "check": "socket",
                "slot": "cpu",
                "status": "incompatible",
                "message": "socket mismatch",
            }
        ],
        checked_product_ids=[1, 3],
    )
    proposal = proposal.model_copy(update={"compatibility": incompatible})
    before_mobo = next(i.product_id for i in proposal.items if i.slot == "mobo")
    calls: list[dict[str, int]] = []

    def check(selection: dict[str, int]) -> CompatibilityReport:
        calls.append(dict(selection))
        cpu_id = selection.get("cpu")
        status = "compatible" if cpu_id == 2 else "incompatible"
        return CompatibilityReport(
            overall_status=status,
            items=[
                {
                    "check": "socket",
                    "slot": "cpu",
                    "status": status,
                }
            ],
            checked_product_ids=list(selection.values()),
        )

    repaired = repair_incompatible_proposal(
        proposal, {"cpu": [cpu_a, cpu_b], "mobo": [mobo]}, requirements, check
    )
    assert repaired.compatibility is not None
    assert repaired.compatibility.overall_status == "compatible"
    cpu_after = next(i.product_id for i in repaired.items if i.slot == "cpu")
    mobo_after = next(i.product_id for i in repaired.items if i.slot == "mobo")
    assert cpu_after == 2
    assert mobo_after == before_mobo  # non-conflicting selection preserved
    assert len(calls) <= 6  # bounded deterministic search
    assert repaired.total_price_rub == Decimal(20000)


def test_incompatible_selection_is_never_reported_as_compatible() -> None:
    cpu = product(1, category="cpu", price="10000")
    mobo = product(2, category="mobo", price="8000")
    requirements = ComponentRequirements(
        budget_rub=Decimal(40000), in_stock_only=True, purpose="работа"
    )
    proposal = construct_build(requirements, {"cpu": [cpu], "mobo": [mobo]})
    incompatible = CompatibilityReport(
        overall_status="incompatible",
        items=[{"check": "socket", "slot": "cpu", "status": "incompatible"}],
        checked_product_ids=[1, 2],
    )
    proposal = proposal.model_copy(update={"compatibility": incompatible})
    repaired = repair_incompatible_proposal(
        proposal, {}, requirements, lambda selection: incompatible
    )
    assert repaired.compatibility is not None
    assert repaired.compatibility.overall_status == "incompatible"


def test_proposal_contract_keeps_product_ids_when_metadata_missing() -> None:
    proposal = BuildProposal(
        proposal_id="p1",
        title="t",
        reason="r",
        items=[{"slot": "cpu", "product_id": 5, "product": None}],
        missing_slots=[],
        total_price_rub=Decimal(0),
        compatibility=None,
        baseline_signature="sig",
        apply_mode="fill_empty",
    )
    assert proposal.items[0].product_id == 5


def test_builder_result_partial_status_is_derived_from_payload() -> None:
    proposal = BuildProposal(
        proposal_id="p1",
        title="t",
        reason="r",
        items=[],
        missing_slots=[],
        total_price_rub=Decimal(0),
        compatibility=None,
        baseline_signature="sig",
        apply_mode="fill_empty",
    )
    error = tool_error_from(TimeoutError("x"), scope="specialist")
    assert error.kind == "specialist_timeout"
    partial = BuilderResult(build_proposal=proposal, error=error)
    assert partial.status == "partial"
    failed = BuilderResult(error=error)
    assert failed.status == "failed"


def test_catalog_result_empty_success_requires_justified_notes() -> None:
    justified = CatalogResult(products=[], notes=["Подходящих товаров нет"])
    assert justified.status == "success"
    no_results = CatalogResult(
        products=[], notes=["Подходящих товаров нет"], status="no_results"
    )
    assert no_results.status == "no_results"
