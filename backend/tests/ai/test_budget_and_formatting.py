"""Regression tests for customer-facing formatting policy and hard budget
enforcement. Deterministic fixtures only: no database, no paid model calls."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
from pydantic_ai import Agent
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ai.uxo import agents as agents_module
from app.ai.uxo import proposal_validation as pv
from app.ai.uxo.agents import build_builder_agent
from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.orchestrator import build_orchestrator, specialist_limits
from app.ai.uxo.prompt_loader import load_prompt
from app.ai.uxo.proposal_validation import validate_proposal
from app.ai.uxo.requirements import parse_requirements
from app.ai.uxo.schemas import (
    BuilderResult,
    BuildItemRef,
    BuildProposal,
    BuildSlots,
    BuildSnapshot,
    ChatRequestContext,
    CompatibilityReport,
    ComponentRequirements,
    ProposalValidationRequest,
    ProposedSlot,
    slots_signature,
)
from app.ai.uxo.skills.builder.pc_configuration.handler import (
    construct_build,
    repair_incompatible_proposal,
)
from tests.ai.fakes import RecordingSessionFactory, product

SLOTS = ("cpu", "mobo", "gpu", "ram", "storage", "psu", "case", "cooling")

CATEGORY_BY_SLOT = {
    "cpu": "cpu",
    "mobo": "mobo",
    "gpu": "gpu",
    "ram": "ram",
    "storage": "storage",
    "psu": "psu",
    "case": "case",
    "cooling": "cooling",
}


def _pool_products() -> dict[str, list]:
    cheap_prices = {
        "cpu": "20000",
        "mobo": "15000",
        "gpu": "60000",
        "ram": "10000",
        "storage": "6000",
        "psu": "10000",
        "case": "7000",
        "cooling": "5000",
    }
    expensive_prices = {
        "cpu": "21990",
        "mobo": "16990",
        "gpu": "64990",
        "ram": "11990",
        "storage": "6990",
        "psu": "12990",
        "case": "8990",
        "cooling": "6990",
    }
    pools: dict[str, list] = {}
    base_id = 100
    for slot in SLOTS:
        category = CATEGORY_BY_SLOT[slot]
        pools[slot] = [
            product(
                base_id,
                name=f"Cheap {slot}",
                category=category,
                price=cheap_prices[slot],
            ),
            product(
                base_id + 1,
                name=f"Expensive {slot}",
                category=category,
                price=expensive_prices[slot],
            ),
        ]
        base_id += 2
    return pools


def _deps(
    *,
    message: str = "Подбери игровой ПК до 150 000 ₽ для 1440p",
    hard_budget: str | None = "150000",
    hard_total: str | None = "150000",
    draft: BuildSnapshot | None = None,
    locale: str = "ru",
) -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale=locale,
        thread_id="t1",
        run_id="run-budget",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="run-budget",
            message=message,
            hard_budget_rub=Decimal(hard_budget) if hard_budget else None,
            hard_total_budget_rub=Decimal(hard_total) if hard_total else None,
            # These tests construct the request context directly (bypassing the
            # HTTP layer, which derives authorization deterministically).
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
        budget=RunBudget(max_delegations=4, timeout_seconds=60.0),
        session_factory=RecordingSessionFactory(),
    )


def _final_builder_output() -> dict[str, object]:
    return {
        "agent": "builder",
        "invoked": True,
        "status": "clarification",
        "build_proposal": None,
        "build_changeset": None,
        "build_review": None,
        "compatibility": None,
        "snapshot": None,
        "saved_builds": [],
        "notes": ["ok"],
        "error": None,
    }


def _tool_returns(result) -> list[dict[str, object]]:
    payloads: list[dict[str, object]] = []
    for message in result.all_messages():
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", "") == "tool-return":
                content = part.content
                if hasattr(content, "model_dump"):
                    payloads.append(content.model_dump(mode="json"))
    return payloads


# ── Prompt contract: language and formatting policy ─────────────────────────


def test_prompts_define_language_and_formatting_contract() -> None:
    common = load_prompt("common.md")
    assert "Answer entirely in the customer's language" in common
    assert "never mix languages" in common
    assert "Never use Markdown tables" in common
    assert "pipe-delimited or ASCII pseudo-tables" in common
    assert "raw HTML" in common
    assert "do not repeat a complete" in common
    assert "eight-slot configuration" in common
    assert "hard constraint" in common
    assert "Compatibility wording" in common
    assert "«совместимо»" in common

    orchestrator = load_prompt("orchestrator.md")
    assert "Do not narrate planned or in-progress tool calls" in orchestrator
    assert "preliminary sentence" in orchestrator
    assert "exactly one coherent final answer" in orchestrator

    builder = load_prompt("builder.md")
    assert "hard constraint" in builder
    assert "budget_rub" in builder
    assert "Markdown table" in builder


def test_builder_instructions_are_composed_from_common_contract() -> None:
    """Every specialist inherits the shared formatting/language contract."""
    from app.ai.uxo.prompt_loader import compose_instructions

    for role in ("orchestrator.md", "catalog.md", "builder.md", "value.md"):
        composed = compose_instructions(role)
        assert "Never use Markdown tables" in composed
        assert "hard constraint" in composed


# ── Customer budget parsing ──────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Подбери игровой ПК до 150 000 ₽ для 1440p", Decimal(150000)),
        ("не дороже 150 тысяч", Decimal(150000)),
        ("максимум 150 000 ₽", Decimal(150000)),
        ("бюджет ограничен 150 000", Decimal(150000)),
        ("up to 150,000 RUB", Decimal(150000)),
        ("no more than 150,000 RUB", Decimal(150000)),
        ("не более 149 999,99 ₽", Decimal("149999.99")),
    ],
    ids=["do-rub", "ne-dorozhe", "max", "limited", "up-to-en", "no-more-en", "decimal"],
)
def test_explicit_maximum_budget_is_extracted(text: str, expected: Decimal) -> None:
    parsed = parse_requirements(text)
    assert parsed.max_budget_rub == expected


@pytest.mark.parametrize(
    "text",
    [
        "Хочу ПК около 150 000 ₽",
        "Собери ПК примерно за 150 000 ₽",
        "мой бюджет около 150 000 ₽",
        "build a pc around 150,000 RUB",
    ],
)
def test_approximate_budget_is_not_a_hard_maximum(text: str) -> None:
    assert parse_requirements(text).max_budget_rub is None


def test_category_detection_distinguishes_total_and_component_budget() -> None:
    total_request = parse_requirements("Подбери игровой ПК до 150 000 ₽ для 1440p")
    assert total_request.max_budget_rub == Decimal(150000)
    assert total_request.category_slug is None

    component_request = parse_requirements("Посоветуй видеокарту до 60 000 ₽")
    assert component_request.max_budget_rub == Decimal(60000)
    assert component_request.category_slug == "gpu"


# ── Authoritative pre-application validation ─────────────────────────────────


def _patch_validation_catalog(monkeypatch, prices: dict[int, str]) -> None:
    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    details = {}
    for pid, price in prices.items():
        details[pid] = SimpleNamespace(
            id=pid,
            slug=f"product-{pid}",
            name=f"Product {pid}",
            price=Decimal(price),
            stock_quantity=3,
            is_active=True,
            cover_image_url=f"/media/{pid}.jpg",
            images=[],
            category=SimpleNamespace(slug="gpu", name="GPU"),
            product_type=SimpleNamespace(name="GPU"),
            manufacturer=SimpleNamespace(name="M"),
            characteristics=[],
        )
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


def _register_guest_proposal(
    items: list[BuildItemRef],
    *,
    budget_max_rub: Decimal | None = None,
) -> tuple[str, str]:
    """Register a server-authoritative proposal and return (id, current signature)."""
    from app.ai.uxo.proposals import proposal_registry
    from app.ai.uxo.schemas import slots_signature
    from app.schemas.build import VALID_SLOTS

    proposal_registry.reset()
    empty = {slot: None for slot in VALID_SLOTS}
    target = dict(empty)
    for item in items:
        target[str(item.slot)] = item.product_id
    record = proposal_registry.register(
        owner_key="guest",
        thread_id="t-budget",
        draft_id=None,
        editing_build_id=None,
        initial_revision=None,
        baseline_slots=empty,
        operation="new_build",
        allowed_slots=list(VALID_SLOTS),
        removal_allowed=False,
        target_slots=target,
        budget_max_rub=budget_max_rub,
    )
    return record.proposal_id, slots_signature(empty)


@pytest.mark.parametrize(
    ("proposed", "valid"),
    [
        ("151920.00", False),
        ("150000.00", True),
        ("149999.99", True),
    ],
    ids=["over-151920", "exact-150000", "under-149999.99"],
)
def test_validation_enforces_hard_customer_maximum(
    monkeypatch, proposed: str, valid: bool
) -> None:
    # Two components: 100000 + remainder, totalling exactly the proposed amount.
    remainder = (Decimal(proposed) - Decimal(100000)).quantize(Decimal("0.01"))
    _patch_validation_catalog(monkeypatch, {1: "100000.00", 2: str(remainder)})
    items = [
        BuildItemRef(slot="cpu", product_id=1),
        BuildItemRef(slot="gpu", product_id=2),
    ]
    proposal_id, empty_sig = _register_guest_proposal(
        items, budget_max_rub=Decimal(150000)
    )
    response = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=items,
            proposal_id=proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            expected_total_rub=Decimal(proposed),
        ),
    )
    assert response.total_price_rub == Decimal(proposed)
    assert response.valid is valid
    assert ("budget_exceeded" in response.reasons) is (not valid)


def test_validation_total_is_decimal_arithmetic_over_unique_products(
    monkeypatch,
) -> None:
    _patch_validation_catalog(monkeypatch, {1: "100000.10", 2: "49999.90", 3: "0.01"})
    items = [
        BuildItemRef(slot="cpu", product_id=1),
        BuildItemRef(slot="gpu", product_id=2),
        BuildItemRef(slot="ram", product_id=3),
    ]
    proposal_id, empty_sig = _register_guest_proposal(
        items, budget_max_rub=Decimal(150000)
    )
    response = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=items,
            proposal_id=proposal_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            expected_total_rub=Decimal("150000.01"),
        ),
    )
    assert response.total_price_rub == Decimal("150000.01")
    assert response.valid is False
    assert "budget_exceeded" in response.reasons
    assert response.price_changed is False


# ── Deterministic construction and repair within the hard maximum ────────────


def test_automatic_selection_fits_hard_budget_and_keeps_baseline() -> None:
    pools = _pool_products()
    existing_cpu = pools["cpu"][0]  # 20000
    baseline = BuildSnapshot(
        slots=BuildSlots(cpu=existing_cpu.product_id),
        baseline_signature=slots_signature({"cpu": existing_cpu.product_id}),
    )
    requirements = ComponentRequirements(
        budget_rub=Decimal(150000),
        purpose="игровой ПК до 150 000 ₽ для 1440p",
    )
    proposal = construct_build(
        requirements,
        pools,
        baseline=baseline,
        baseline_products={existing_cpu.product_id: existing_cpu},
    )
    assert proposal.missing_slots == []
    assert proposal.total_price_rub <= Decimal(150000)
    assert proposal.budget_max_rub == Decimal(150000)
    items = {str(item.slot): item for item in proposal.items}
    assert items["cpu"].product_id == existing_cpu.product_id
    authoritative = sum(
        item.product.price_rub for item in proposal.items if item.product is not None
    )
    assert proposal.total_price_rub == authoritative


def test_existing_draft_selection_counts_towards_total_budget() -> None:
    pools = _pool_products()
    expensive_cpu = pools["cpu"][1]  # 21990
    baseline = BuildSnapshot(
        slots=BuildSlots(cpu=expensive_cpu.product_id),
        baseline_signature=slots_signature({"cpu": expensive_cpu.product_id}),
    )
    # Budget that only fits if the preserved CPU is counted in the total.
    requirements = ComponentRequirements(
        budget_rub=Decimal(135000),
        purpose="ПК в бюджет",
    )
    proposal = construct_build(
        requirements,
        pools,
        baseline=baseline,
        baseline_products={expensive_cpu.product_id: expensive_cpu},
    )
    assert proposal.total_price_rub <= Decimal(135000)
    assert proposal.missing_slots == []
    items = {str(item.slot): item for item in proposal.items}
    assert items["cpu"].product_id == expensive_cpu.product_id


def test_compatibility_repair_never_exceeds_budget() -> None:
    pools = _pool_products()
    requirements = ComponentRequirements(
        budget_rub=Decimal(150000),
        purpose="ПК в бюджет",
    )
    proposal = construct_build(requirements, pools)
    assert proposal.total_price_rub <= Decimal(150000)

    report_sequence = [
        CompatibilityReport(
            overall_status="incompatible",
            items=[
                {
                    "check": "slot_gpu",
                    "slot": "gpu",
                    "product_id": proposal.items[2].product_id,
                    "status": "incompatible",
                }
            ],
        ),
        CompatibilityReport(overall_status="compatible", items=[]),
    ]
    checks: list[dict[str, int]] = []

    def checker(selection: dict[str, int]) -> CompatibilityReport:
        checks.append(selection)
        return CompatibilityReport(overall_status="compatible", items=[])

    incompatible = proposal.model_copy(update={"compatibility": report_sequence[0]})
    repaired = repair_incompatible_proposal(
        incompatible, pools, requirements, checker, max_swaps=3, max_checks=6
    )
    assert repaired.total_price_rub <= Decimal(150000)
    assert repaired.compatibility is not None
    assert repaired.compatibility.overall_status == "compatible"
    # The swap happened only because the new total still fits the budget.
    assert checks, "repair must verify the swapped selection"

    # A budget with no headroom rejects the same expensive alternative instead.
    tight = ComponentRequirements(budget_rub=Decimal(133000), purpose="ПК в бюджет")
    tight_proposal = construct_build(tight, pools)
    assert tight_proposal.total_price_rub == Decimal(133000)
    tight_checks: list[dict[str, int]] = []

    def tight_checker(selection: dict[str, int]) -> CompatibilityReport:
        tight_checks.append(selection)
        return CompatibilityReport(overall_status="compatible", items=[])

    unchanged = repair_incompatible_proposal(
        tight_proposal.model_copy(update={"compatibility": report_sequence[0]}),
        pools,
        tight,
        tight_checker,
    )
    # No candidate fits the remaining headroom, so nothing is swapped and the
    # total is never pushed over the hard budget.
    assert tight_checks == []
    assert unchanged.total_price_rub <= Decimal(133000)


# ── Tool-level enforcement (explicit ids, alternatives, infeasible) ─────────


def _run_builder_tool(
    monkeypatch,
    *,
    deps: UXODeps,
    pools: dict[str, list],
    tool_args: dict[str, object],
) -> dict[str, object]:
    from app.services import compatibility as compatibility_service

    refs: dict[int, object] = {}
    for items in pools.values():
        for ref in items:
            refs[ref.product_id] = ref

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

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        if any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        ):
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        info.output_tools[0].name,
                        _final_builder_output(),
                        tool_call_id="o1",
                    )
                ]
            )
        return ModelResponse(
            parts=[ToolCallPart("create_build_proposal", tool_args, tool_call_id="c1")]
        )

    agent = build_builder_agent(FunctionModel(model_fn))
    result = agent.run_sync("собери пк", deps=deps)
    returns = _tool_returns(result)
    assert returns
    return returns[0]


def test_explicit_ids_over_budget_are_replaced_by_feasible_alternatives(
    monkeypatch,
) -> None:
    pools = _pool_products()
    expensive = [
        {"slot": slot, "product_id": pools[slot][1].product_id} for slot in SLOTS
    ]
    over_budget_total = sum(pools[slot][1].price_rub for slot in SLOTS)
    assert over_budget_total == Decimal(151920)

    payload = _run_builder_tool(
        monkeypatch,
        deps=_deps(),
        pools=pools,
        tool_args={
            "requirements": {
                "purpose": "игровой ПК до 150 000 ₽ для 1440p",
                "in_stock_only": True,
                "limit": 6,
            },
            "product_ids": expensive,
        },
    )
    assert payload["error"] is None
    proposal = payload["build_proposal"]
    assert proposal is not None
    assert Decimal(str(proposal["total_price_rub"])) <= Decimal(150000)
    assert proposal["budget_max_rub"] == "150000"
    assert len(proposal["items"]) == 8
    assert proposal["missing_slots"] == []
    # The rescued configuration is the deterministic feasible one, not 151 920.
    assert Decimal(str(proposal["total_price_rub"])) == Decimal(133000)


def test_no_feasible_configuration_reports_honest_notes_without_proposal(
    monkeypatch,
) -> None:
    # Make every cheap candidate expensive: no complete build fits 150 000.
    expensive_only: dict[str, list] = {}
    for slot in SLOTS:
        expensive_only[slot] = [
            product(
                500 + SLOTS.index(slot),
                name=f"Premium {slot}",
                category=CATEGORY_BY_SLOT[slot],
                price="30000",
            )
        ]
    explicit = [
        {"slot": slot, "product_id": expensive_only[slot][0].product_id}
        for slot in SLOTS
    ]
    payload = _run_builder_tool(
        monkeypatch,
        deps=_deps(),
        pools=expensive_only,
        tool_args={
            "requirements": {
                "purpose": "игровой ПК до 150 000 ₽",
                "in_stock_only": True,
                "limit": 6,
            },
            "product_ids": explicit,
        },
    )
    assert payload["error"] is None
    assert payload["build_proposal"] is None
    notes = " ".join(payload["notes"])
    assert "150 000" in notes
    assert "240 000" in notes  # cheapest complete total (8 × 30 000)
    assert "увеличить бюджет" in notes


def test_automatic_selection_without_feasible_build_returns_notes(
    monkeypatch,
) -> None:
    expensive_only: dict[str, list] = {}
    for slot in SLOTS:
        expensive_only[slot] = [
            product(
                700 + SLOTS.index(slot),
                name=f"Premium {slot}",
                category=CATEGORY_BY_SLOT[slot],
                price="30000",
            )
        ]
    payload = _run_builder_tool(
        monkeypatch,
        deps=_deps(),
        pools=expensive_only,
        tool_args={
            "requirements": {
                "purpose": "игровой ПК до 150 000 ₽",
                "budget_rub": "150000",
                "in_stock_only": True,
                "limit": 6,
            }
        },
    )
    assert payload["error"] is None
    assert payload["build_proposal"] is None
    assert any("150 000" in note for note in payload["notes"])


# ── Orchestrator propagation and sanitising ─────────────────────────────────


def test_orchestrator_propagates_customer_maximum_into_builder_task(
    monkeypatch,
) -> None:
    captured: list[str] = []

    def builder_fn(messages, info: AgentInfo) -> ModelResponse:
        if not any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        ):
            captured.append(str(messages[-1].parts[-1]))
        return ModelResponse(
            parts=[
                ToolCallPart(
                    info.output_tools[0].name,
                    _final_builder_output(),
                    tool_call_id="o1",
                )
            ]
        )

    builder = build_builder_agent(FunctionModel(builder_fn))
    stub = Agent(TestModel(call_tools=[], custom_output_args={}), output_type=object)
    orchestrator = build_orchestrator(
        TestModel(call_tools=["delegate_to_builder"], custom_output_text="Готово"),
        stub,  # type: ignore[arg-type]
        builder,
        stub,  # type: ignore[arg-type]
    )
    deps = _deps()
    orchestrator.run_sync("Подбери игровой ПК до 150 000 ₽", deps=deps)
    joined = "\n".join(captured)
    # The task the specialist received carries the authoritative customer maximum.
    assert "150000" in joined


def test_fabricated_over_budget_proposal_is_dropped_by_orchestrator(
    monkeypatch,
) -> None:
    over_budget = BuildProposal(
        proposal_id="fabricated-1",
        title="Предложенная конфигурация",
        reason="x",
        items=[
            ProposedSlot(slot=slot, product_id=None)  # type: ignore[arg-type]
            for slot in SLOTS
        ],
        missing_slots=[],
        total_price_rub=Decimal(151920),
        compatibility=None,
        baseline_signature="sig",
        apply_mode="fill_empty",
    )

    def builder_fn(messages, info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[
                ToolCallPart(
                    info.output_tools[0].name,
                    {
                        **_final_builder_output(),
                        "status": "success",
                        "build_proposal": over_budget.model_dump(mode="json"),
                    },
                    tool_call_id="o1",
                )
            ]
        )

    builder = build_builder_agent(FunctionModel(builder_fn))
    stub = Agent(TestModel(call_tools=[], custom_output_args={}), output_type=object)
    orchestrator = build_orchestrator(
        TestModel(call_tools=["delegate_to_builder"], custom_output_text="Готово"),
        stub,  # type: ignore[arg-type]
        builder,
        stub,  # type: ignore[arg-type]
    )
    deps = _deps()
    result = orchestrator.run_sync("Подбери игровой ПК до 150 000 ₽", deps=deps)
    payloads = _tool_returns(result)
    builder_payload = next(p for p in payloads if p.get("agent") == "builder")
    assert builder_payload["build_proposal"] is None
    assert any("сервером" in note for note in builder_payload["notes"])


def test_customer_financial_budget_is_separate_from_agent_execution_limits() -> None:
    deps = _deps()
    assert deps.request_context.hard_total_budget_rub == Decimal(150000)
    # Agent execution policy is unchanged by the customer's purchase budget.
    assert specialist_limits("builder").request_limit == 20
    assert specialist_limits("catalog").request_limit == 12
    assert specialist_limits("value").request_limit == 12
    # A 150 000 RUB budget never restricts tool calls or time.
    assert deps.budget.tool_calls_used == 0
    assert deps.budget.timeout_seconds == 60.0


def test_builder_result_sanitizer_keeps_stored_authoritative_totals(
    monkeypatch,
) -> None:
    from app.ai.uxo.orchestrator import _sanitize_builder_result

    stored = BuildProposal(
        proposal_id="proposal-1",
        title="Предложенная конфигурация",
        reason="x",
        items=[
            ProposedSlot(slot="cpu", product_id=1, product=product(1, price="100000")),
            ProposedSlot(
                slot="gpu", product_id=2, product=product(2, price="49999.99")
            ),
        ],
        missing_slots=[],
        total_price_rub=Decimal(999999),  # wrong arithmetic from the model
        compatibility=None,
        baseline_signature="sig",
        apply_mode="fill_empty",
    )
    deps = _deps()
    deps.store_result("builder", "build_proposal", stored)
    ctx = SimpleNamespace(deps=deps)
    model_output = BuilderResult(
        build_proposal=stored.model_copy(update={"total_price_rub": Decimal(1)})
    )
    sanitized = _sanitize_builder_result(ctx, model_output)  # type: ignore[arg-type]
    assert sanitized.build_proposal is not None
    assert sanitized.build_proposal.total_price_rub == Decimal("149999.99")
