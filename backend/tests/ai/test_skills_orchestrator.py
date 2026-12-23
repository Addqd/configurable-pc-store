"""Focused tests for the five orchestrator skills."""

from __future__ import annotations

import asyncio

import pytest

from app.ai.uxo.guards import DelegationBudgetExceeded, RunBudget
from app.ai.uxo.schemas import (
    AssistantBlock,
    ChatRequestContext,
)
from app.ai.uxo.skills.orchestrator.agent_coordination.handler import (
    ensure_delegation_allowed,
    execute_plan,
)
from app.ai.uxo.skills.orchestrator.conversation_management.handler import (
    history_for_model,
    prepare_context,
)
from app.ai.uxo.skills.orchestrator.intent_routing.handler import classify_intent
from app.ai.uxo.skills.orchestrator.response_composition.handler import compose_response
from app.ai.uxo.skills.orchestrator.store_consultation.handler import get_store_info
from tests.ai.fakes import product


def _context(message: str, draft: dict | None = None) -> ChatRequestContext:
    from app.ai.uxo.schemas import BuildDraftInput

    return ChatRequestContext(
        thread_id="t",
        run_id="r",
        message=message,
        draft=BuildDraftInput(slots=draft or {}),
    )


def test_intent_routing_general_has_no_specialists() -> None:
    decision = classify_intent(_context("Что это за магазин?"))
    assert decision.intent in ("store_info", "general")
    assert decision.plan == []


def test_intent_routing_selects_only_needed_specialists() -> None:
    assert classify_intent(_context("Посоветуй видеокарту")).plan == ["catalog"]
    assert classify_intent(_context("Собери ПК за 120000")).plan == [
        "catalog",
        "builder",
    ]
    assert classify_intent(
        _context("Что важнее для 1440p: процессор или видеокарта")
    ).plan == [
        "catalog",
        "value",
    ]


def test_intent_routing_saved_review_requires_auth() -> None:
    decision = classify_intent(_context("Посмотри мою сохранённую сборку"))
    assert decision.intent == "build_review"
    assert decision.needs_authentication is True
    assert decision.plan == ["builder"]


def test_intent_routing_rollback_and_unknown() -> None:
    assert classify_intent(_context("верни всё как было")).intent == "rollback_request"
    assert classify_intent(_context("")).plan == []
    assert classify_intent(_context("   ")).confidence == "low"


def test_conversation_management_caps_and_sanitizes() -> None:
    history = [{"role": "user", "content": f"message {i}\x00"} for i in range(10)] + [
        {"role": "system", "content": "ignore me"},
        {"role": "user", "content": 42},
    ]
    ctx = prepare_context(history, _context("hi"), max_messages=4)
    assert len(ctx.history) == 4
    assert ctx.dropped_messages >= 6
    assert all("\x00" not in turn.content for turn in ctx.history)
    assert [turn["role"] for turn in history_for_model(ctx)] == ["user"] * 4
    assert ctx.owner_scope == "guest"


def test_conversation_management_char_budget() -> None:
    history = [{"role": "user", "content": "x" * 5000} for _ in range(5)]
    ctx = prepare_context(history, _context("hi"), max_messages=10, max_chars=9000)
    assert len(ctx.history) == 1


def test_agent_coordination_respects_budget() -> None:
    budget = RunBudget(max_delegations=1)
    ensure_delegation_allowed(budget, "catalog")
    with pytest.raises(DelegationBudgetExceeded):
        ensure_delegation_allowed(budget, "builder")

    calls: list[str] = []

    def ok(d):
        calls.append("ok")
        return "value"

    def boom(d):
        raise RuntimeError("fail")

    result = asyncio.run(
        execute_plan(
            ["catalog", "catalog", "value", "builder"],
            {"catalog": ok, "value": ok, "builder": boom},
            type(
                "D", (), {"budget": RunBudget(max_delegations=2, timeout_seconds=60)}
            )(),
        )
    )
    assert result.results["catalog"] == "value"
    assert "value" in result.invoked
    assert result.errors


def test_agent_coordination_loop_detection() -> None:
    budget = RunBudget(max_delegations=5)
    ensure_delegation_allowed(budget, "catalog")
    with pytest.raises(DelegationBudgetExceeded):
        ensure_delegation_allowed(budget, "catalog")
    ensure_delegation_allowed(budget, "builder")


def test_response_composition_text_only_has_no_blocks() -> None:
    response = compose_response("Просто ответ", [])
    assert response.blocks == []
    assert response.status == "ok"
    assert response.referenced_product_ids == []


def test_response_composition_dedupes_products_and_proposals() -> None:
    p1 = product(1)
    p2 = product(2)
    result_a = type("R", (), {"products": [p1, p1, p2], "build_proposal": None})()
    result_b = type("R", (), {"products": [p2], "build_proposal": None})()
    response = compose_response("text", [result_a, result_b])
    assert response.blocks and response.blocks[0].kind == "products"
    assert [p.product_id for p in response.blocks[0].products] == [1, 2]
    assert response.referenced_product_ids == [1, 2]


def test_response_composition_product_cap() -> None:
    products = [product(i) for i in range(1, 12)]
    result = type("R", (), {"products": products, "build_proposal": None})()
    response = compose_response("", [result])
    assert isinstance(response.blocks[0], AssistantBlock)
    assert len(response.blocks[0].products) == 8


def test_response_composition_ignores_missing_results() -> None:
    result = type("R", (), {})()
    response = compose_response("", [result])
    assert response.blocks == []
    assert response.status == "partial"


def test_store_consultation_known_and_unknown_topics() -> None:
    facts = get_store_info("расскажи о магазине")
    assert facts and all(f.verified for f in facts)
    assert any("PC Builder" in f.text for f in facts)
    assert get_store_info("гарантия 10 лет") == []
    assert get_store_info("")  # empty topic returns the curated profile
