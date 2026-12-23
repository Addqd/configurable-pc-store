"""Coordinated regression tests: operations, Value, registry, concurrency.

Deterministic doubles only: no live database, no paid provider calls.
Synthetic capacity measurements are written to `.agent/tmp/concurrency-report.json`
inside the workspace and are explicitly NOT evidence of production DeepSeek/VPS
throughput.
"""

from __future__ import annotations

import asyncio
import json
import time
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.ai.shared.concurrency import (
    ActiveRunRegistry,
    CapacityExceededError,
    ProviderCallGate,
    RunAdmission,
    capacity,
)
from app.ai.shared.model import CountingModel
from app.ai.uxo import proposal_validation as pv
from app.ai.uxo.authorization import interpret_operation
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.guards import (
    ModelCallDiagnostics,
    ModelRequestGate,
    RunBudget,
    SlidingWindowRateLimiter,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.uxo.proposals import ProposalRegistry, proposal_registry
from app.ai.uxo.routing import plan_required_execution
from app.ai.uxo.schemas import (
    BuildItemRef,
    ChatRequestContext,
    CompatibilityReport,
    ConversationContext,
    ProductReference,
    ProposalValidationRequest,
    ResolvedReference,
    ValueResult,
    slots_signature,
)
from app.ai.uxo.value_execution import (
    deterministic_price_execution,
    verify_value_result,
)
from app.schemas.build import VALID_SLOTS
from tests.ai.fakes import product, snapshot

REPORT_PATH = (
    Path(__file__).resolve().parents[3] / ".agent" / "tmp" / "concurrency-report.json"
)


def _samsung() -> ProductReference:
    return product(4, name="Samsung 990 PRO 1 ТБ", category="storage", price="11990")


def _wd() -> ProductReference:
    return product(8, name="WD Black SN850X 2 ТБ", category="storage", price="16990")


def _context(message: str, **overrides: object) -> ChatRequestContext:
    base: dict[str, object] = {
        "thread_id": "t",
        "run_id": "r",
        "message": message,
        "locale": "ru",
    }
    base.update(overrides)
    return ChatRequestContext(**base)  # type: ignore[arg-type]


# ── Task 08: source/target operation interpretation ──────────────────────────


def test_replace_operation_distinguishes_source_and_target() -> None:
    samsung, wd = _samsung(), _wd()
    draft = snapshot({"storage": 4}, owner="user:1")
    conversation = ConversationContext(offered_product_ids=[4, 8])
    resolved = ResolvedReference(status="none")

    for message, expected_source, expected_target in (
        ("Замени Samsung на WD", 4, 8),
        ("Вместо Samsung поставь WD", 4, 8),
        ("Поменяй WD на Samsung", 8, 4),
    ):
        auth, directive = interpret_operation(
            message,
            locale="ru",
            conversation=conversation,
            resolved=resolved,
            parsed_category_slug=None,
            draft_snapshot=draft,
            candidates=[samsung, wd],
            draft_products=[samsung],
        )
        assert directive.action == "replace"
        assert directive.slot == "storage"
        assert directive.source_product_id == expected_source
        assert directive.target_product_id == expected_target
        assert auth.operation == "modify_slots"
        assert auth.allowed_slots == ("storage",)
        assert not auth.removal_allowed


def test_questions_negations_quotes_and_hypotheticals_never_authorize() -> None:
    samsung, wd = _samsung(), _wd()
    draft = snapshot({"storage": 4}, owner="user:1")
    conversation = ConversationContext(offered_product_ids=[4, 8])
    resolved = ResolvedReference(status="none")
    cases = [
        "Объясни, что означает команда «верни как было»",
        "Объясни команду верни как было",
        "Объясни, что значит удалить SSD",
        "Не удаляй SSD",
        "Проверь совместимость, ничего не меняй",
        "Что если заменить Samsung на WD?",
        "Стоит ли переплачивать за WD?",
    ]
    for message in cases:
        auth, directive = interpret_operation(
            message,
            locale="ru",
            conversation=conversation,
            resolved=resolved,
            parsed_category_slug="storage",
            draft_snapshot=draft,
            candidates=[samsung, wd],
            draft_products=[samsung],
        )
        assert auth.operation != "rollback", message
        assert not auth.mutations_allowed, message
        assert not auth.removal_allowed, message
        assert directive.authorization_effect in ("none", "clarification")
    # An unambiguous imperative rollback still authorizes.
    rollback_auth, rollback_directive = interpret_operation(
        "Верни как было",
        locale="ru",
        conversation=conversation,
        resolved=resolved,
        parsed_category_slug=None,
        draft_snapshot=draft,
    )
    assert rollback_auth.operation == "rollback"
    assert rollback_directive.explicit_rollback is True


def test_ambiguous_replace_asks_one_clarification() -> None:
    draft = snapshot({"storage": 4}, owner="user:1")
    auth, directive = interpret_operation(
        "Замени Samsung на что-нибудь",
        locale="ru",
        conversation=None,
        resolved=ResolvedReference(status="none"),
        parsed_category_slug=None,
        draft_snapshot=draft,
        candidates=[],
        draft_products=[_samsung()],
    )
    assert directive.action == "replace"
    assert directive.ambiguity is True
    assert directive.clarification_required
    assert auth.operation == "general"
    assert not auth.mutations_allowed


# ── Task 11: mandatory routing and Value verification ────────────────────────


@pytest.mark.parametrize(
    ("message", "mandatory", "value_mode", "financial"),
    [
        ("Посоветуй видеокарту для 1440p", ("catalog",), "none", False),
        ("Сравни характеристики Samsung и WD", ("catalog",), "none", False),
        ("Сравни цены Samsung и WD", ("catalog", "value"), "deterministic", True),
        ("Какой из этих SSD дешевле?", ("catalog", "value"), "deterministic", True),
        ("На сколько WD дороже Samsung?", ("catalog", "value"), "deterministic", True),
        ("Стоит ли переплачивать за WD?", ("catalog", "value"), "agent", True),
        ("Как сэкономить на этой сборке?", ("value", "catalog"), "agent", True),
        (
            "Сколько я сэкономлю, если заменю этот компонент?",
            ("builder", "value"),
            "agent",
            True,
        ),
        ("Проверь совместимость", ("builder",), "none", False),
    ],
)
def test_mandatory_routing_rules(
    message: str, mandatory: tuple[str, ...], value_mode: str, financial: bool
) -> None:
    plan = plan_required_execution(_context(message))
    assert set(mandatory).issubset(set(plan.mandatory))
    assert plan.value_mode == value_mode
    assert plan.financial is financial


def test_follow_up_comparison_with_offered_identities_needs_no_catalog() -> None:
    context = _context(
        "Что из них дешевле?",
        conversation=ConversationContext(offered_product_ids=[4, 8]),
    )
    plan = plan_required_execution(context)
    assert plan.value_mode == "deterministic"
    assert not plan.requires_product_resolution
    assert plan.mandatory == ("value",)


def test_deterministic_price_execution_and_mandatory_verification() -> None:
    samsung, wd = _samsung(), _wd()
    execution = deterministic_price_execution([wd, samsung], "ru")
    assert execution.satisfied
    assert execution.mode == "deterministic"
    assert execution.operation == "compare_verified_prices"
    assert execution.result.product_comparison is not None
    comparison = execution.result.product_comparison.comparison
    assert comparison.spread_rub == Decimal(5000)
    assert comparison.cheapest_product_id == 4
    assert comparison.most_expensive_product_id == 8

    required = plan_required_execution(_context("Сравни цены Samsung и WD"))
    assert (
        verify_value_result(
            execution.result, required=required, required_product_ids=[4, 8]
        )
        == []
    )
    # A successful delegation with only a price snapshot and notes is NOT enough.
    snapshot_only = ValueResult(
        status="success",
        price_snapshot=execution.result.price_snapshot,
        notes=["ok"],
    )
    missing = verify_value_result(
        snapshot_only, required=required, required_product_ids=[4, 8]
    )
    assert "missing_product_comparison" in missing
    # A comparison that misses one requested product is rejected.
    partial = deterministic_price_execution(
        [wd, product(9, category="storage", price="7000")], "ru"
    )
    missing_partial = verify_value_result(
        partial.result, required=required, required_product_ids=[4, 8]
    )
    assert "comparison_missing_products" in missing_partial
    # Insufficient identity evidence never fabricates a comparison.
    insufficient = deterministic_price_execution([samsung], "ru")
    assert not insufficient.satisfied
    assert insufficient.result.product_comparison is None


# ── Task 09: server-authoritative proposal registry ─────────────────────────


def _register(
    registry: ProposalRegistry,
    *,
    owner: str = "guest",
    target: dict[str, int | None] | None = None,
    baseline: dict[str, int | None] | None = None,
    operation: str = "new_build",
    allowed: list[str] | None = None,
    removal_allowed: bool = False,
    draft_id: str | None = None,
    budget_max: Decimal | None = None,
):
    return registry.register(
        owner_key=owner,
        thread_id="thread",
        draft_id=draft_id,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots=baseline or {},
        operation=operation,  # type: ignore[arg-type]
        allowed_slots=allowed or list(VALID_SLOTS),
        removal_allowed=removal_allowed,
        target_slots=target or {},
        budget_max_rub=budget_max,
    )


def _patch_catalog(monkeypatch, details: dict[int, SimpleNamespace]) -> None:
    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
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


def _detail(
    pid: int,
    price: str,
    *,
    category: str = "cpu",
    characteristics: list[SimpleNamespace] | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=pid,
        slug=f"p-{pid}",
        name=f"Product {pid}",
        price=Decimal(price),
        stock_quantity=5,
        is_active=True,
        cover_image_url=f"/media/{pid}.jpg",
        images=[],
        category=SimpleNamespace(slug=category, name=category.upper()),
        product_type=SimpleNamespace(name=category),
        manufacturer=SimpleNamespace(name="Brand"),
        characteristics=characteristics or [],
    )


def test_registry_bounds_ttl_owner_isolation_and_cleanup() -> None:
    registry = ProposalRegistry(ttl_seconds=1.0, max_entries=2)
    first = _register(registry, owner="user:1", target={"cpu": 1})
    assert first.proposal_id.startswith("prp_")
    assert registry.get(first.proposal_id, "user:1") is first
    # Cross-user lookup reveals nothing.
    assert registry.get(first.proposal_id, "user:2") is None
    assert registry.get("unknown", "user:1") is None

    # Expiration is reclaimed automatically on access.
    first.expires_at = time.monotonic() - 1
    assert registry.get(first.proposal_id, "user:1") is None
    assert registry.expired_reclaimed >= 1

    # Bounded size evicts the oldest entry.
    a = _register(registry, target={"cpu": 1})
    _register(registry, target={"cpu": 2})
    _register(registry, target={"cpu": 3})
    assert registry.size() == 2
    assert registry.evicted >= 1
    assert registry.get(a.proposal_id, "guest") is None


def test_validation_derives_effects_only_from_registry(monkeypatch) -> None:
    _patch_catalog(
        monkeypatch,
        {
            1: _detail(1, "10000", category="cpu"),
            2: _detail(2, "20000", category="storage"),
            9: _detail(9, "500", category="cpu"),
        },
    )
    empty_sig = slots_signature({})

    proposal_registry.reset()
    # Unauthorized target substitution: the client claims a wider operation and
    # supplies another product id; the registered target is product 1 only.
    record = _register(
        proposal_registry,
        target={"cpu": 1},
        operation="modify_slots",
        allowed=["cpu"],
    )
    substituted = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=9)],
            proposal_id=record.proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            operation="new_build",
            allowed_slots=list(VALID_SLOTS),
            removal_allowed=True,
        ),
    )
    assert substituted.code == "unauthorized_operation"
    assert any("unauthorized_target:cpu" in r for r in substituted.reasons)

    # Unauthorized removal: registered target keeps the component.
    record_removal = _register(
        proposal_registry,
        owner="user:1",
        baseline={"cpu": 1},
        target={"cpu": 1},
        operation="modify_slots",
        allowed=["cpu"],
        removal_allowed=False,
    )
    removal = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="ram", product_id=9)],
            proposal_id=record_removal.proposal_id,
            baseline_signature=slots_signature({"cpu": 1}),
            current_signature=slots_signature({"cpu": 1}),
            removal_allowed=True,
            operation="new_build",
        ),
        owner_key="user:1",
    )
    assert removal.code == "unauthorized_operation"
    assert any("unauthorized_removal:cpu" in r for r in removal.reasons)

    # Different draft is rejected; missing draft identity is rejected too.
    draft_record = _register(
        proposal_registry,
        target={"cpu": 1},
        draft_id="draft-A",
    )
    wrong_draft = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=draft_record.proposal_id,
            draft_id="draft-B",
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert wrong_draft.code == "changed_draft"
    missing_draft = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=draft_record.proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert missing_draft.code == "changed_draft"

    # Foreign owner / unknown / expired proposal -> proposal_expired (no leak).
    foreign = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=draft_record.proposal_id,
            draft_id="draft-A",
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
        owner_key="user:99",
    )
    assert foreign.code == "proposal_expired"
    unknown = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id="prp_unknown",
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert unknown.code == "proposal_expired"
    draft_record.expires_at = time.monotonic() - 1
    expired = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=draft_record.proposal_id,
            draft_id="draft-A",
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert expired.code == "proposal_expired"

    # Budget maximum is taken from the registry; client cannot raise it.
    budget_record = _register(
        proposal_registry,
        target={"cpu": 1, "storage": 2},
        budget_max=Decimal(15000),
    )
    over_budget = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[
                BuildItemRef(slot="cpu", product_id=1),
                BuildItemRef(slot="storage", product_id=2),
            ],
            proposal_id=budget_record.proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            max_total_rub=Decimal(999999),
        ),
    )
    assert over_budget.code == "budget_exceeded"

    # Reapplication is allowed and counted; the id is not consumed on first use.
    record_apply = _register(proposal_registry, target={"cpu": 1})
    request = ProposalValidationRequest(
        items=[BuildItemRef(slot="cpu", product_id=1)],
        proposal_id=record_apply.proposal_id,
        baseline_signature=empty_sig,
        current_signature=empty_sig,
    )
    first = pv.validate_proposal(SimpleNamespace(), request)
    proposal_registry.mark_applied(record_apply.proposal_id, "guest", 1)
    second = pv.validate_proposal(SimpleNamespace(), request)
    proposal_registry.mark_applied(record_apply.proposal_id, "guest", 2)
    assert first.valid and second.valid
    assert record_apply.application_count == 2
    assert record_apply.status == "restored"
    assert record_apply.applied_revisions == [1, 2]


def test_validation_returns_complete_structured_characteristics(monkeypatch) -> None:
    power_rows = [
        SimpleNamespace(
            code="thermal_design_power_w",
            name="Теплопакет",
            data_type="number",
            editor="number",
            unit="Вт",
            value=125,
            display_value="125 Вт",
            options=[],
            show_in_short=True,
            show_in_details=True,
        ),
        SimpleNamespace(
            code="socket",
            name="Сокет",
            data_type="string",
            editor="select",
            unit=None,
            value="AM5",
            display_value="AM5",
            options=[],
            show_in_short=True,
            show_in_details=True,
        ),
    ]
    _patch_catalog(
        monkeypatch,
        {1: _detail(1, "30000", category="cpu", characteristics=power_rows)},
    )
    empty_sig = slots_signature({})
    proposal_registry.reset()
    record = _register(proposal_registry, target={"cpu": 1})
    response = pv.validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=record.proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert response.valid
    assert len(response.product_details) == 1
    detail = response.product_details[0]
    rows = {row.code: row for row in detail.characteristics}
    assert rows["thermal_design_power_w"].value == 125
    assert rows["socket"].value == "AM5"
    assert rows["thermal_design_power_w"].show_in_details is True


# ── Task 12: isolation, active runs, limiter cleanup ─────────────────────────


def test_active_run_registry_duplicate_and_expiry() -> None:
    registry = ActiveRunRegistry(ttl_seconds=1.0)
    assert registry.acquire("user:1", "thread-a") is True
    assert registry.acquire("user:1", "thread-a") is False
    # Another owner with identical client thread id is independent.
    assert registry.acquire("user:2", "thread-a") is True
    # Same owner with another conversation is independent.
    assert registry.acquire("user:1", "thread-b") is True
    registry.release("user:1", "thread-a")
    assert registry.acquire("user:1", "thread-a") is True
    # A stale entry expires instead of blocking forever.
    registry._entries[("user:1", "thread-a")] = time.monotonic() - 5
    assert registry.acquire("user:1", "thread-a") is True


def test_rate_limiter_reclaims_expired_entries() -> None:
    limiter = SlidingWindowRateLimiter(window_seconds=0.01)
    limiter.check("user:1", 2)
    limiter.check("user:2", 2)
    assert limiter.tracked_keys() == 2
    time.sleep(0.03)
    assert limiter.tracked_keys() == 0
    # Normal operation resumes after cleanup.
    limiter.check("user:1", 2)


def test_identical_client_run_and_thread_ids_do_not_merge_owners() -> None:
    user_one = UXODeps(
        user=None,
        locale="ru",
        thread_id="same-thread",
        run_id="same-run",
        request_context=_context("x"),
    )
    user_two = UXODeps(
        user=None,
        locale="ru",
        thread_id="same-thread",
        run_id="same-run",
        request_context=_context("x"),
    )
    assert user_one.results is not None and user_two.results is not None
    user_one.store_result("value", "price_snapshot", {"owner": 1})
    user_two.store_result("value", "price_snapshot", {"owner": 2})
    assert user_one.results.get("value", "price_snapshot") == {"owner": 1}
    assert user_two.results.get("value", "price_snapshot") == {"owner": 2}
    user_one.results.discard_all()
    assert user_two.results.get("value", "price_snapshot") == {"owner": 2}
    # Independent budgets.
    user_one.budget.charge_tool_call()
    assert user_two.budget.tool_calls_used == 0


# ── Task 13: admission, provider capacity, cleanup ───────────────────────────


def test_provider_gate_bounds_concurrency_and_releases_on_cancel() -> None:
    async def scenario() -> None:
        gate = ProviderCallGate(max_calls=2, wait_seconds=0.05)

        async def work(index: int) -> None:
            async with gate.slot():
                await asyncio.sleep(0.02)

        tasks = [asyncio.create_task(work(i)) for i in range(6)]
        await asyncio.sleep(0.005)
        # Cancel half of the active/waiting requests: no permit may leak.
        for task in tasks[:3]:
            task.cancel()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        cancelled = sum(isinstance(item, asyncio.CancelledError) for item in results)
        assert cancelled >= 1
        assert gate.active == 0
        assert gate.metrics.provider_peak <= 2
        # Normal operation resumes after cancellations.
        async with gate.slot():
            pass
        assert gate.active == 0

    asyncio.run(scenario())


def test_counting_model_holds_permit_only_for_provider_call_and_no_charge_on_refusal() -> (
    None
):
    def function(messages, info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("ok")])

    model = CountingModel(FunctionModel(function))
    capacity.providers = ProviderCallGate(max_calls=1, wait_seconds=0.05)
    budget = RunBudget(max_total_requests=1, timeout_seconds=60)
    diagnostics = ModelCallDiagnostics(
        run_id="r1", agent="orchestrator", budget=budget, request_limit=10
    )
    token = set_model_call_context(diagnostics)
    try:
        params = ModelRequestParameters()
        response = asyncio.run(model.request([], None, params))
        assert response is not None
        assert capacity.providers.active == 0
        assert budget.requests_used == 1

        # Budget exhausted: the next attempt is refused before dispatch and the
        # provider permit is released without charging another request.
        from app.ai.uxo.guards import AggregateBudgetExceededError

        with pytest.raises(AggregateBudgetExceededError):
            asyncio.run(model.request([], None, params))
        assert capacity.providers.active == 0
        assert budget.requests_used == 1
    finally:
        reset_model_call_context(token)

    # A provider failure releases the permit as well.
    def failing(messages, info: AgentInfo) -> ModelResponse:
        raise RuntimeError("provider down")

    failing_model = CountingModel(FunctionModel(failing))
    capacity.providers = ProviderCallGate(max_calls=1, wait_seconds=0.05)
    token = set_model_call_context(
        ModelCallDiagnostics(run_id="r2", agent="orchestrator", budget=RunBudget())
    )
    try:
        with pytest.raises(RuntimeError):
            asyncio.run(failing_model.request([], None, ModelRequestParameters()))
        assert capacity.providers.active == 0
    finally:
        reset_model_call_context(token)


def test_provider_refusal_before_dispatch_does_not_charge_budget() -> None:
    def function(messages, info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("ok")])

    model = CountingModel(FunctionModel(function))
    capacity.providers = ProviderCallGate(max_calls=1, wait_seconds=0.01)
    budget = RunBudget(max_total_requests=5, timeout_seconds=60)
    ModelRequestGate.reset()

    async def scenario() -> None:
        holder_ready = asyncio.Event()
        release_holder = asyncio.Event()

        async def holder() -> None:
            async with capacity.providers.slot():
                holder_ready.set()
                await release_holder.wait()

        holder_task = asyncio.create_task(holder())
        await holder_ready.wait()
        token = set_model_call_context(
            ModelCallDiagnostics(run_id="r3", agent="orchestrator", budget=budget)
        )
        try:
            with pytest.raises(CapacityExceededError):
                await model.request([], None, ModelRequestParameters())
        finally:
            reset_model_call_context(token)
            release_holder.set()
            await holder_task
        assert budget.requests_used == 0
        assert ModelRequestGate.attempted() == 0
        assert capacity.providers.active == 0

    asyncio.run(scenario())


def test_nested_delegation_does_not_deadlock_and_run_capacity_releases_on_stream_close() -> (
    None
):
    async def scenario() -> None:
        runs = RunAdmission(max_active=2, max_waiting=4, wait_seconds=0.2)
        providers = ProviderCallGate(max_calls=2, wait_seconds=0.2)

        async def parent_run(index: int) -> int:
            await runs.acquire()
            try:
                # Orchestrator provider call (permit held only for the call).
                async with providers.slot():
                    await asyncio.sleep(0.005)
                # Nested specialist call while the parent run is still admitted.
                async with providers.slot():
                    await asyncio.sleep(0.005)
                return index
            finally:
                runs.release()

        results = await asyncio.wait_for(
            asyncio.gather(parent_run(1), parent_run(2)), timeout=2
        )
        assert results == [1, 2]
        assert runs.active == 0
        assert providers.active == 0

        # Stream lifecycle: capacity stays held while streaming and is released
        # when the body iterator finishes or fails.
        released = {"count": 0}

        async def failing_stream():
            try:
                yield "first"
                raise RuntimeError("stream broke")
            finally:
                released["count"] += 1

        await runs.acquire()
        active_before = runs.active
        assert active_before == 1
        generator = failing_stream()
        with pytest.raises(RuntimeError):
            async for _ in generator:
                pass
        runs.release()
        assert released["count"] == 1
        assert runs.active == 0
        # Capacity available again after stream failure.
        await runs.acquire()
        runs.release()

    asyncio.run(scenario())


def _percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(fraction * (len(ordered) - 1))))
    return round(ordered[index], 4)


def test_run_admission_synthetic_concurrency_levels_and_metrics() -> None:
    levels = [1, 5, 10, 25, 50, 100, 250, 500]
    report: list[dict[str, object]] = []

    async def run_level(
        users: int,
        *,
        max_active: int,
        max_waiting: int,
        wait_seconds: float,
        work_seconds: float,
    ) -> dict[str, object]:
        runs = RunAdmission(
            max_active=max_active,
            max_waiting=max_waiting,
            wait_seconds=wait_seconds,
        )
        providers = ProviderCallGate(max_calls=max_active + 4, wait_seconds=1.0)
        latencies: list[float] = []
        first_token_latencies: list[float] = []
        cancelled = 0
        failed = 0
        tokens = 0
        started = time.monotonic()
        seen_ids: set[int] = set()

        async def user(index: int) -> None:
            nonlocal cancelled, failed, tokens
            try:
                wait = await runs.acquire()
                try:
                    begin = time.monotonic()
                    async with providers.slot():
                        await asyncio.sleep(work_seconds)
                        tokens += 1
                    first_token_latencies.append(time.monotonic() - begin)
                    latencies.append(time.monotonic() - begin + wait)
                    seen_ids.add(index)
                finally:
                    runs.release()
            except CapacityExceededError:
                raise
            except asyncio.CancelledError:
                cancelled += 1
                raise
            except Exception:
                failed += 1

        async def runner(index: int) -> str:
            try:
                await user(index)
                return "accepted"
            except CapacityExceededError:
                return "rejected"

        tasks = [asyncio.create_task(runner(i)) for i in range(users)]
        # Cancel a quarter of requests mid-flight for the larger workloads.
        if users >= 25:
            await asyncio.sleep(work_seconds / 2)
            for task in tasks[-max(1, users // 4) :]:
                task.cancel()
        outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        accepted = sum(1 for item in outcomes if item == "accepted")
        rejected = sum(1 for item in outcomes if item == "rejected")
        cancelled = sum(
            1 for item in outcomes if isinstance(item, asyncio.CancelledError)
        )
        elapsed = time.monotonic() - started
        assert runs.active == 0
        assert runs.waiting == 0
        assert providers.active == 0
        assert runs.metrics.active_runs_peak <= max_active
        # Isolation: every accepted user only observed its own completion.
        assert len(seen_ids) == accepted
        entry = {
            "users": users,
            "max_active_runs": max_active,
            "max_waiting_runs": max_waiting,
            "accepted": accepted,
            "rejected": rejected,
            "cancelled": cancelled,
            "failed": failed,
            "peak_active_runs": runs.metrics.active_runs_peak,
            "provider_peak": providers.metrics.provider_peak,
            "avg_admission_wait_s": round(
                runs.metrics.total_admission_wait_seconds
                / max(1, runs.metrics.admissions),
                4,
            ),
            "p50_completion_s": _percentile(latencies, 0.50),
            "p95_completion_s": _percentile(latencies, 0.95),
            "p50_time_to_first_token_s": _percentile(first_token_latencies, 0.50),
            "total_tokens": tokens,
            "elapsed_s": round(elapsed, 3),
            "cleanup_ok": runs.active == 0
            and providers.active == 0
            and runs.waiting == 0,
        }
        assert accepted + rejected + cancelled == users
        return entry

    async def scenario() -> None:
        for level in levels:
            # Bounded overload scenario (production-like capacity relationship).
            overload = await run_level(
                level,
                max_active=16,
                max_waiting=32,
                wait_seconds=0.05,
                work_seconds=0.01,
            )
            assert overload["cleanup_ok"] is True
            # Generous capacity scenario to observe genuine overlap.
            generous = await run_level(
                level,
                max_active=min(200, max(1, level)),
                max_waiting=level,
                wait_seconds=1.0,
                work_seconds=0.01,
            )
            assert generous["cleanup_ok"] is True
            report.append({"scenario": "bounded_overload", **overload})
            report.append({"scenario": "generous_capacity", **generous})
            # Normal operation resumes after overload.
            recovery = RunAdmission(max_active=1, max_waiting=0, wait_seconds=0.0)
            await recovery.acquire()
            recovery.release()
            assert recovery.active == 0

    asyncio.run(scenario())
    assert len(report) == len(levels) * 2
    # Overlap actually happens for independent users under generous capacity.
    fifty = next(
        item
        for item in report
        if item["users"] == 50 and item["scenario"] == "generous_capacity"
    )
    assert fifty["peak_active_runs"] and fifty["peak_active_runs"] > 1
    # Sustained overload is rejected instead of queued indefinitely.
    five_hundred = next(
        item
        for item in report
        if item["users"] == 500 and item["scenario"] == "bounded_overload"
    )
    assert five_hundred["rejected"] > 0
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(
        json.dumps(
            {
                "note": (
                    "Synthetic in-process admission measurements using deterministic "
                    "fake work; NOT evidence of production DeepSeek/VPS throughput."
                ),
                "levels": levels,
                "results": report,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def test_stream_failure_releases_run_capacity_through_wrapper() -> None:
    from starlette.responses import Response as StarletteResponse

    from app.ai.uxo.orchestrator import orchestrator_limits
    from app.api.ai import _with_run_diagnostics

    async def scenario() -> None:
        runs = RunAdmission(max_active=1, max_waiting=0, wait_seconds=0.0)
        await runs.acquire()
        released: list[bool] = []

        class FailingResponse(StarletteResponse):
            def __init__(self) -> None:
                super().__init__(content=b"")

                async def body():
                    yield b"data: {}\n\n"
                    raise RuntimeError("stream failure")

                self.body_iterator = body()

        deps = UXODeps(
            user=None,
            locale="ru",
            thread_id="t-stream",
            run_id="r-stream",
            request_context=_context("x"),
        )

        def on_close() -> None:
            runs.release()
            released.append(True)

        response = _with_run_diagnostics(
            FailingResponse(), deps, orchestrator_limits(), [], on_close=on_close
        )
        chunks: list[object] = []
        with pytest.raises(RuntimeError):
            async for chunk in response.body_iterator:  # type: ignore[union-attr]
                chunks.append(chunk)
        assert chunks
        assert released == [True]
        assert runs.active == 0
        # Capacity is available again after a failed streaming response.
        await runs.acquire()
        runs.release()

    asyncio.run(scenario())


def test_mandatory_value_precomputed_before_stream_without_fabricated_agent_claim() -> (
    None
):
    from app.api.ai import _precompute_mandatory_value

    samsung, wd = _samsung(), _wd()

    class FakeAgent:
        def __init__(self) -> None:
            self.calls = 0

        async def run(self, prompt, **kwargs):
            self.calls += 1
            assert "Value specialist" in prompt
            comparison = deterministic_price_execution([samsung, wd], "ru")
            return SimpleNamespace(output=comparison.result)

    async def scenario() -> None:
        prepared = {
            "candidate_refs": [samsung, wd],
            "draft_refs": [],
            "resolved_target_ref": None,
        }
        # Deterministic arithmetic: no provider/agent call at all.
        context = _context("Сравни цены Samsung и WD")
        deps = UXODeps(
            user=None,
            locale="ru",
            thread_id="t-det",
            run_id="r-det",
            request_context=context,
        )
        frames = await _precompute_mandatory_value(
            SimpleNamespace(value=FakeAgent()), deps, prepared, context, context.message
        )
        assert len(frames) == 1
        assert "uxo_value_deterministic" in frames[0]
        assert deps.request_audit.get("value_execution") == "deterministic"
        assert deps.results is not None
        stored = deps.results.get("value", "value_comparison")
        assert stored is not None and stored.comparison.spread_rub == Decimal(5000)

        # Qualitative judgement: the real Value agent path is invoked once and
        # reported truthfully as a pre-invoked specialist.
        agent = FakeAgent()
        context2 = _context("Стоит ли переплачивать за WD?")
        deps2 = UXODeps(
            user=None,
            locale="ru",
            thread_id="t-agent",
            run_id="r-agent",
            request_context=context2,
        )
        frames2 = await _precompute_mandatory_value(
            SimpleNamespace(value=agent), deps2, prepared, context2, context2.message
        )
        assert agent.calls == 1
        assert any("uxo_specialist_preinvoked" in frame for frame in frames2)
        assert deps2.request_audit.get("value_execution") == "agent"
        assert deps2.budget.state_of("value") == "succeeded"

    asyncio.run(scenario())


def test_existing_accepted_runs_finish_during_new_user_saturation() -> None:
    async def scenario() -> None:
        runs = RunAdmission(max_active=1, max_waiting=2, wait_seconds=0.05)
        accepted_finished = asyncio.Event()

        async def accepted_run() -> None:
            await runs.acquire()
            try:
                await asyncio.sleep(0.03)
                accepted_finished.set()
            finally:
                runs.release()

        accepted_task = asyncio.create_task(accepted_run())
        await asyncio.sleep(0.002)

        async def newcomer() -> str:
            try:
                await runs.acquire()
                runs.release()
                return "accepted"
            except CapacityExceededError:
                return "rejected"

        newcomers = [asyncio.create_task(newcomer()) for _ in range(10)]
        await accepted_task
        assert accepted_finished.is_set()
        results = await asyncio.gather(*newcomers)
        assert results.count("rejected") > 0
        assert runs.active == 0
        assert runs.waiting == 0

    asyncio.run(scenario())
