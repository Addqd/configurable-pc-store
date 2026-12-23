"""`delegate_to_search`: one package of references, foreign refs rejected."""

from __future__ import annotations

import asyncio

from app.ai.bao import orchestrator as bao_orchestrator
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import ProductSet, SearchResult, SearchTask, ToolResult
from tests.ai.bao.fakes import ctx, deps, product_set


def _register_set(owner: str, ids: list[int]) -> tuple[str, ProductSet]:
    data = product_set(ids)
    record = reference_registry.register(kind="product_set", owner=owner, payload=data)
    return record.ref, data


def test_repeated_reference_to_eight_products_is_one_package(monkeypatch) -> None:
    deps_value = deps()
    ref, data = _register_set(deps_value.owner_scope, [1, 2, 3, 4, 5, 6, 7, 8])
    calls: list[str] = []

    async def fake_delegate(ctx_value, target, prompt):
        calls.append(prompt)
        return ToolResult[SearchResult](
            status="ok", data=SearchResult(kind="products", products=data), refs=[ref]
        )

    monkeypatch.setattr(bao_orchestrator, "_delegate", fake_delegate)
    result = asyncio.run(
        bao_orchestrator.delegate_to_search(
            ctx(deps_value),
            SearchTask(kind="products", goal="покажи эти товары"),
            refs=[ref],
        )
    )
    assert len(calls) == 1
    assert result.status == "ok"
    assert result.refs == [ref]
    assert result.data is not None and len(result.data.products.items) == 8


def test_foreign_reference_is_rejected(monkeypatch) -> None:
    deps_value = deps()
    foreign_ref, _ = _register_set("admin:999", [1, 2])
    prompts: list[str] = []

    async def fake_delegate(ctx_value, target, prompt):
        prompts.append(prompt)
        return ToolResult[SearchResult](status="ok", data=SearchResult(kind="products"))

    monkeypatch.setattr(bao_orchestrator, "_delegate", fake_delegate)
    result = asyncio.run(
        bao_orchestrator.delegate_to_search(
            ctx(deps_value), SearchTask(kind="products"), refs=[foreign_ref]
        )
    )
    assert "some_references_were_rejected" in result.warnings
    assert foreign_ref not in prompts[0]
