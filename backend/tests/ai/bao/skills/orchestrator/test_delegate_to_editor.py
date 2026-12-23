"""`delegate_to_editor`: only an explicit change request prepares a proposal."""

from __future__ import annotations

import asyncio

from app.ai.bao import orchestrator as bao_orchestrator
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    EditIntent,
    EditResult,
    ProposalTarget,
    ProposalView,
    ToolResult,
)
from tests.ai.bao.fakes import ctx, deps, product_set

VIEW = ProposalView(
    block_id="proposal_1",
    proposal_id="bao_1",
    revision=1,
    state="ready",
    operation="product.update",
    target=ProposalTarget(kind="product", title="SSD", product_id=42),
)


def test_explicit_change_passes_the_verified_target_to_the_editor(monkeypatch) -> None:
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    prompts: list[str] = []

    async def fake_delegate(ctx_value, target, prompt):
        prompts.append(prompt)
        return ToolResult[EditResult](
            status="ok",
            data=EditResult(
                summary="Prepared change", proposal=VIEW, proposal_ref=None
            ),
        )

    monkeypatch.setattr(bao_orchestrator, "_delegate", fake_delegate)
    result = asyncio.run(
        bao_orchestrator.delegate_to_editor(
            ctx(deps_value),
            EditIntent(kind="product", goal="снизь цену на 5%", mode="update"),
            targets=[record.ref],
        )
    )
    assert record.ref in prompts[0]
    assert result.data is not None and result.data.proposal is VIEW


def test_foreign_target_reference_never_reaches_the_editor(monkeypatch) -> None:
    deps_value = deps()
    foreign = reference_registry.register(
        kind="product_set", owner="admin:999", payload=product_set([42])
    )
    prompts: list[str] = []

    async def fake_delegate(ctx_value, target, prompt):
        prompts.append(prompt)
        return ToolResult[EditResult](
            status="needs_input",
            data=EditResult(summary="no target", missing_fields=["targets"]),
        )

    monkeypatch.setattr(bao_orchestrator, "_delegate", fake_delegate)
    result = asyncio.run(
        bao_orchestrator.delegate_to_editor(
            ctx(deps_value),
            EditIntent(kind="product", goal="снизь цену", mode="update"),
            targets=[foreign.ref],
        )
    )
    assert foreign.ref not in prompts[0]
    assert result.status == "needs_input"


def test_the_editor_tools_only_prepare_and_never_write() -> None:
    from pydantic_ai.models.test import TestModel

    from app.ai.bao.agents import build_editor_agent

    agent = build_editor_agent(TestModel())
    names = set(agent._function_toolset.tools)
    assert names == {
        "get_product_editor_context",
        "prepare_product_change",
        "prepare_bulk_product_change",
        "prepare_review_change",
        "prepare_gallery_change",
    }
    for name in names:
        assert "apply" not in name and "undo" not in name
