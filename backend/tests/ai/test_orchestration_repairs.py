"""Regression tests for orchestration, delegation, timeout and builder tool hydration."""

from __future__ import annotations

import asyncio
import json
from decimal import Decimal
from types import SimpleNamespace

from pydantic_ai import Agent
from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app.ai.uxo.agents import (
    build_builder_agent,
    build_catalog_agent,
    build_value_agent,
)
from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.orchestrator import build_orchestrator
from app.ai.uxo.schemas import (
    BuildSlots,
    BuildSnapshot,
    ChatRequestContext,
    CompatibilityReport,
    slots_signature,
)
from tests.ai.fakes import RecordingSessionFactory


def _deps(draft: BuildSnapshot | None = None, *, timeout: float = 60.0) -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message="добавь видеокарту",
            authorized_operation="modify_slots",
            authorized_slots=["gpu"],
        ),
        draft_snapshot=draft,
        budget=RunBudget(max_delegations=4, timeout_seconds=timeout),
        session_factory=RecordingSessionFactory(),
    )


def _minimal_builder_output() -> dict[str, object]:
    # A justified clarification: the typed contract rejects an empty success.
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
        "notes": ["Уточните бюджет и назначение сборки."],
        "error": None,
    }


def _tool_returns(result) -> list[dict[str, object]]:
    values: list[dict[str, object]] = []
    for message in result.all_messages():
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", "") == "tool-return":
                content = part.content
                if hasattr(content, "model_dump"):
                    values.append(content.model_dump(mode="json"))
                elif isinstance(content, str):
                    try:
                        parsed = json.loads(content)
                        values.append(
                            parsed if isinstance(parsed, dict) else {"raw": content}
                        )
                    except ValueError:
                        values.append({"raw": content})
                elif isinstance(content, dict):
                    values.append(content)
                else:
                    values.append({"raw": str(content)})
    return values


def test_repeated_delegation_after_success_is_rejected_without_second_invocation() -> (
    None
):
    catalog = build_catalog_agent(
        TestModel(call_tools=[], custom_output_args={"products": [], "notes": ["ok"]})
    )
    builder = build_builder_agent(
        TestModel(call_tools=[], custom_output_args=_minimal_builder_output())
    )
    value = build_value_agent(
        TestModel(call_tools=[], custom_output_args={"notes": ["ok"]})
    )
    orchestrator = build_orchestrator(
        TestModel(
            call_tools=["delegate_to_catalog", "delegate_to_catalog"],
            custom_output_text="Готово",
        ),
        catalog,
        builder,
        value,
    )
    deps = _deps()
    result = orchestrator.run_sync("найди видеокарту", deps=deps)
    assert result.output == "Готово"
    returns = _tool_returns(result)
    assert len(returns) == 2
    first = returns[0]
    second = returns[1]
    assert first["invoked"] is True and first["error"] is None
    assert second["invoked"] is False
    assert second["error"]["kind"] == "duplicate_delegation"  # type: ignore[index]
    assert deps.budget.delegations == {"catalog": "succeeded"}


def test_failed_specialist_is_not_retried_and_returns_rejected_attempt() -> None:
    class FailingCatalog:
        def __init__(self) -> None:
            self.calls = 0

        async def run(self, *args, **kwargs):
            self.calls += 1
            raise TimeoutError("specialist timeout")

    failing_catalog = FailingCatalog()
    builder = build_builder_agent(
        TestModel(call_tools=[], custom_output_args=_minimal_builder_output())
    )
    value = build_value_agent(
        TestModel(call_tools=[], custom_output_args={"notes": ["ok"]})
    )
    orchestrator = build_orchestrator(
        TestModel(
            call_tools=["delegate_to_catalog", "delegate_to_catalog"],
            custom_output_text="Готово",
        ),
        failing_catalog,  # type: ignore[arg-type]
        builder,
        value,
    )
    deps = _deps()
    result = orchestrator.run_sync("найди видеокарту", deps=deps)
    returns = _tool_returns(result)
    assert len(returns) == 2
    first = returns[0]
    second = returns[1]
    assert first["invoked"] is True
    assert first["error"]["kind"] == "specialist_timeout"  # type: ignore[index]
    assert second["invoked"] is False
    assert second["error"]["kind"] == "duplicate_delegation"  # type: ignore[index]
    assert failing_catalog.calls == 1
    assert deps.budget.delegations.get("catalog") == "failed"


def test_nested_specialist_timeout_is_propagated_and_classified() -> None:
    builder: Agent[UXODeps, object] = Agent(
        TestModel(
            call_tools=["slow_tool"], custom_output_args=_minimal_builder_output()
        ),
        deps_type=UXODeps,
        output_type=object,
    )

    @builder.tool
    async def slow_tool(ctx) -> str:
        await asyncio.sleep(2.5)
        return "late"

    catalog = build_catalog_agent(
        TestModel(call_tools=[], custom_output_args={"products": [], "notes": ["ok"]})
    )
    value = build_value_agent(
        TestModel(call_tools=[], custom_output_args={"notes": ["ok"]})
    )
    orchestrator = build_orchestrator(
        TestModel(call_tools=["delegate_to_builder"], custom_output_text="Готово"),
        catalog,
        builder,  # type: ignore[arg-type]
        value,
    )
    deps = _deps(timeout=6.0)
    result = orchestrator.run_sync("собери сборку", deps=deps)
    returns = _tool_returns(result)
    assert returns
    payload = returns[0]
    assert payload["invoked"] is True
    assert payload["error"]["kind"] == "specialist_timeout"  # type: ignore[index]
    assert "error_class=RunTimedOut" not in payload["error"]["message"]  # type: ignore[index]


def test_build_proposal_tool_preserves_existing_draft_and_hydrates_products(
    monkeypatch,
) -> None:
    from app.ai.uxo import agents as agents_module
    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    existing_cpu = SimpleNamespace(
        id=1,
        slug="cpu-1",
        name="Existing CPU",
        price=Decimal(20000),
        stock_quantity=4,
        is_active=True,
        cover_image_url="/cpu.jpg",
        images=[],
        category=SimpleNamespace(slug="cpu", name="CPU"),
        product_type=SimpleNamespace(name="CPU"),
        manufacturer=SimpleNamespace(name="M"),
        characteristics=[],
    )
    new_gpu = SimpleNamespace(
        id=2,
        slug="gpu-2",
        name="New GPU",
        price=Decimal(30000),
        stock_quantity=2,
        is_active=True,
        cover_image_url="/gpu.jpg",
        images=[],
        category=SimpleNamespace(slug="gpu", name="GPU"),
        product_type=SimpleNamespace(name="GPU"),
        manufacturer=SimpleNamespace(name="M"),
        characteristics=[],
    )
    details = {1: existing_cpu, 2: new_gpu}
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
    )
    monkeypatch.setattr(
        catalog_service,
        "get_products_by_ids",
        lambda db, ids, include_inactive=False: {
            pid: details[pid] for pid in ids if pid in details
        },
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_slot_compatibility",
        lambda db, pid, slot: SimpleNamespace(status="compatible", message="ok"),
    )
    monkeypatch.setattr(
        agents_module,
        "check_build_selection",
        lambda selection, deps: CompatibilityReport(
            overall_status="unknown", checked_product_ids=sorted(selection.values())
        ),
    )
    monkeypatch.setattr(
        agents_module,
        "fetch_references",
        lambda db, ids, include_inactive=False: {
            pid: (
                __import__(
                    "app.ai.uxo.skills.catalog.product_search.handler",
                    fromlist=["to_product_reference"],
                ).to_product_reference(details[pid])
            )
            for pid in ids
            if pid in details
        },
    )

    slots = {
        "cpu": 1,
        "mobo": None,
        "gpu": None,
        "ram": None,
        "storage": None,
        "psu": None,
        "case": None,
        "cooling": None,
    }
    baseline = BuildSnapshot(
        slots=BuildSlots(**slots), baseline_signature=slots_signature(slots)
    )

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        tool_names = [t.name for t in info.function_tools]
        if messages and any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        ):
            output_name = info.output_tools[0].name
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        output_name, _minimal_builder_output(), tool_call_id="o1"
                    )
                ]
            )
        assert "create_build_proposal" in tool_names
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "create_build_proposal",
                    {
                        "requirements": {
                            "budget_rub": "100000",
                            "in_stock_only": True,
                            "limit": 6,
                        },
                        "product_ids": [{"slot": "gpu", "product_id": 2}],
                    },
                    tool_call_id="c1",
                )
            ]
        )

    agent = build_builder_agent(FunctionModel(model_fn))
    deps = _deps(baseline)
    result = agent.run_sync("добавь видеокарту", deps=deps)
    returns = _tool_returns(result)
    assert returns
    payload = returns[0]
    assert payload["error"] is None
    proposal = payload["build_proposal"]
    items = {item["slot"]: item for item in proposal["items"]}
    assert items["cpu"]["product_id"] == 1
    assert items["cpu"]["product"]["product_id"] == 1
    assert items["cpu"]["product"]["name"] == "Existing CPU"
    assert items["gpu"]["product_id"] == 2
    assert items["gpu"]["product"]["product_id"] == 2
    assert Decimal(str(proposal["total_price_rub"])) == Decimal(50000)
    assert proposal["apply_mode"] == "fill_empty"
