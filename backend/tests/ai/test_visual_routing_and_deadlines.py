"""Visual search routing, deterministic execution and bounded deadlines.

Covers: the single routing decision (validated photograph + explicit request for
an identical/similar store product), priority over generic known-component
reference inference even with a populated draft, execution at most once per
request with verified-result reuse, bounded visual deadline derivation, honest
timeout/cancellation behaviour and precomputation with a populated draft,
previous catalog results and a pending proposal.
"""

from __future__ import annotations

import asyncio
import io
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image
from pydantic_ai.messages import (
    ModelMessage,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.ai.shared.image_input import validate_image_bytes
from app.ai.uxo import agents as agents_module
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.orchestrator import build_orchestrator, visual_execution_timeout
from app.ai.uxo.proposals import proposal_registry
from app.ai.uxo.routing import plan_required_execution, wants_visual_product_search
from app.ai.uxo.schemas import (
    CatalogResult,
    ChatRequestContext,
    ConversationContext,
    ProductPage,
    VisualCandidateVerdict,
    VisualComparisonResult,
    VisualRecognition,
)
from app.ai.uxo.skills.catalog.visual_product_search import handler as visual
from app.api import ai as ai_api
from tests.ai.fakes import RecordingSessionFactory, product, snapshot

EIGHT_SLOTS = {
    "cpu": 1,
    "mobo": 2,
    "gpu": 3,
    "ram": 4,
    "storage": 5,
    "psu": 6,
    "case": 7,
    "cooling": 8,
}


def _png(size: tuple[int, int] = (48, 48)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, (90, 120, 150)).save(buffer, format="PNG")
    return buffer.getvalue()


def _context(message: str, *, has_image: bool) -> ChatRequestContext:
    return ChatRequestContext(
        thread_id="t1",
        run_id="r1",
        message=message,
        has_image_attachment=has_image,
    )


def _deps(
    *,
    message: str,
    has_image: bool = True,
    draft: dict[str, int] | None = None,
    offered: list[int] | None = None,
    pending_proposal_id: str | None = None,
) -> UXODeps:
    conversation = (
        ConversationContext(
            offered_product_ids=offered or [],
            pending_proposal_id=pending_proposal_id,
        )
        if (offered or pending_proposal_id)
        else None
    )
    return UXODeps(
        user=None,
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message=message,
            has_image_attachment=has_image,
            conversation=conversation,
        ),
        draft_snapshot=snapshot(draft) if draft is not None else None,
        budget=RunBudget(
            max_delegations=3,
            timeout_seconds=180.0,
            max_total_requests=60,
            max_total_tool_calls=90,
        ),
        session_factory=RecordingSessionFactory(),
        image=validate_image_bytes(_png()) if has_image else None,
        owner_scope="guest:owner",
    )


class _FakeSettings:
    def __init__(
        self,
        *,
        remaining: float,
        provider: float = 45.0,
        specialist: float = 120.0,
        reserve: float = 5.0,
    ) -> None:
        self.ai_specialist_reserve_seconds = reserve
        self.effective_provider_attempt_timeout = provider
        self.effective_specialist_timeout = specialist
        self.remaining = remaining


def test_visual_routing_requires_photo_and_explicit_request() -> None:
    assert wants_visual_product_search(
        _context("Покажи похожие в каталоге.", has_image=True)
    )
    assert not wants_visual_product_search(
        _context("Покажи похожие в каталоге.", has_image=False)
    )
    assert not wants_visual_product_search(_context("", has_image=True))
    # A plain component-listing request with a photo is not a visual search.
    assert not wants_visual_product_search(
        _context("Покажи компоненты сборки", has_image=True)
    )
    plan = plan_required_execution(
        _context("Найди такую же в каталоге", has_image=True)
    )
    assert plan.mandatory == ("catalog",)
    assert plan.intent == "product_search"


def test_visual_deadline_is_bounded_by_remaining_and_specialist_budget() -> None:
    # Comfortable request: two provider stages plus the bounded cover stage.
    assert visual_execution_timeout(
        200.0, _FakeSettings(remaining=200.0)
    ) == pytest.approx(98.0)
    # Tight remaining deadline minus the final orchestration reserve.
    assert visual_execution_timeout(
        30.0, _FakeSettings(remaining=30.0)
    ) == pytest.approx(25.0)
    # Almost expired request never produces a zero/negative timeout.
    assert visual_execution_timeout(3.0, _FakeSettings(remaining=3.0)) == pytest.approx(
        1.0
    )
    # The existing specialist budget is always the ceiling.
    assert visual_execution_timeout(
        200.0, _FakeSettings(remaining=200.0, provider=60.0)
    ) == pytest.approx(120.0)
    # Shorter provider timeout shrinks the stage requirement.
    assert visual_execution_timeout(
        200.0, _FakeSettings(remaining=200.0, provider=20.0)
    ) == pytest.approx(48.0)


def test_visual_search_has_priority_over_known_component_reference(
    monkeypatch,
) -> None:
    calls = {"recognize": 0, "references": 0}
    ref = product(10, name="ASUS TUF RTX 4070 OC 12GB")

    async def fake_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        calls["recognize"] += 1
        return VisualRecognition(
            recognizable=True,
            category_slug="gpu",
            manufacturer="ASUS",
            model="ASUS TUF RTX 4070 OC 12GB",
            confidence="high",
            search_terms=["asus rtx 4070"],
        )

    async def fake_compare(
        original: Any, candidates: list[tuple[int, Any]], **kwargs: Any
    ) -> VisualComparisonResult:
        return VisualComparisonResult(
            verdicts=[VisualCandidateVerdict(product_id=10, match="similar")]
        )

    async def fake_fetch(url: str | None) -> bytes | None:
        return _png()

    def forbidden_reference_products(*args: Any, **kwargs: Any) -> CatalogResult:
        calls["references"] += 1
        raise AssertionError("known-component reference path must not run")

    monkeypatch.setattr(visual, "recognize_component", fake_recognize)
    monkeypatch.setattr(visual, "compare_candidates", fake_compare)
    monkeypatch.setattr(visual, "_fetch_cover_bytes", fake_fetch)
    monkeypatch.setattr(
        visual,
        "search_catalog",
        lambda filters, scoped: ProductPage(items=[ref], total=1),
    )
    monkeypatch.setattr(visual, "fetch_references", lambda db, ids: {10: ref})
    monkeypatch.setattr(
        "app.ai.uxo.orchestrator.load_reference_products", forbidden_reference_products
    )

    def catalog_reply(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        raise AssertionError("Catalog model loop must not run for a visual request")

    catalog_stub = agents_module.build_catalog_agent(FunctionModel(catalog_reply))

    def orchestrator_reply(
        messages: list[ModelMessage], info: AgentInfo
    ) -> ModelResponse:
        last = messages[-1].parts[-1] if messages and messages[-1].parts else None
        if isinstance(last, ToolReturnPart):
            return ModelResponse(parts=[TextPart("Готово")])
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "delegate_to_catalog",
                    {
                        "task": {
                            "goal": "show components",
                            "reference_source": "current_draft",
                        }
                    },
                    tool_call_id="t1",
                )
            ]
        )

    orchestrator = build_orchestrator(
        FunctionModel(orchestrator_reply),
        catalog_stub,
        catalog_stub,
        catalog_stub,  # type: ignore[arg-type]
    )
    message = "Покажи похожие в каталоге."
    deps = _deps(message=message, draft=EIGHT_SLOTS)
    result = orchestrator.run_sync(message, deps=deps)

    payload = next(
        part.content
        for message_item in result.all_messages()
        for part in getattr(message_item, "parts", [])
        if getattr(part, "part_kind", "") == "tool-return"
        and getattr(part, "tool_name", "") == "delegate_to_catalog"
    )
    assert isinstance(payload, CatalogResult)
    assert payload.reference_source == "visual_search"
    assert [item.product_id for item in payload.products] == [10]
    assert calls["recognize"] == 1
    assert calls["references"] == 0
    # The verified visual result is stored purposefully in the request results.
    assert deps.stored_results("catalog").get("catalog_visual_result") is not None


def test_visual_search_executes_once_and_reuses_the_verified_result(
    monkeypatch,
) -> None:
    calls = {"recognize": 0}
    ref = product(10, name="ASUS TUF RTX 4070 OC 12GB")

    async def fake_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        calls["recognize"] += 1
        return VisualRecognition(
            recognizable=True,
            category_slug="gpu",
            manufacturer="ASUS",
            model="ASUS TUF RTX 4070 OC 12GB",
            confidence="high",
            search_terms=["asus rtx 4070"],
        )

    async def fake_compare(
        original: Any, candidates: list[tuple[int, Any]], **kwargs: Any
    ) -> VisualComparisonResult:
        return VisualComparisonResult(
            verdicts=[VisualCandidateVerdict(product_id=10, match="similar")]
        )

    async def fake_fetch(url: str | None) -> bytes | None:
        return _png()

    monkeypatch.setattr(visual, "recognize_component", fake_recognize)
    monkeypatch.setattr(visual, "compare_candidates", fake_compare)
    monkeypatch.setattr(visual, "_fetch_cover_bytes", fake_fetch)
    monkeypatch.setattr(
        visual,
        "search_catalog",
        lambda filters, scoped: ProductPage(items=[ref], total=1),
    )
    monkeypatch.setattr(visual, "fetch_references", lambda db, ids: {10: ref})

    deps = _deps(message="Найди похожую видеокарту", draft=EIGHT_SLOTS)
    first = asyncio.run(visual.search_products_by_image(deps, goal="similar"))
    second = asyncio.run(visual.search_products_by_image(deps, goal="similar"))
    assert calls["recognize"] == 1
    assert [p.product_id for p in first.products] == [10]
    assert second is first


def test_visual_search_timeout_degrades_honestly(monkeypatch) -> None:
    ref = product(10)
    clock = {"now": 100.0}

    async def fake_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        # The recognition request itself consumes the whole visual deadline.
        clock["now"] += 5.0
        return VisualRecognition(
            recognizable=True,
            category_slug="gpu",
            confidence="high",
            search_terms=["rtx"],
        )

    async def fake_fetch(url: str | None) -> bytes | None:
        return _png()

    monkeypatch.setattr(visual, "recognize_component", fake_recognize)
    monkeypatch.setattr(visual, "_fetch_cover_bytes", fake_fetch)
    monkeypatch.setattr(
        visual,
        "search_catalog",
        lambda filters, scoped: ProductPage(items=[ref], total=1),
    )
    monkeypatch.setattr(visual, "fetch_references", lambda db, ids: {10: ref})
    monkeypatch.setattr(visual.time, "monotonic", lambda: clock["now"])

    deps = _deps(message="Найди похожую видеокарту")
    result = asyncio.run(
        visual.search_products_by_image(deps, goal="similar", timeout=1.0)
    )
    assert result.status == "no_results"
    assert result.products == []
    assert result.reference_source == "visual_search"
    summary = deps.stored_results("catalog").get("catalog_visual_results")
    assert summary is not None
    assert summary.stage == "timeout"
    assert any("срок" in note or "истекло" in note for note in result.notes)


def test_visual_search_provider_timeout_is_not_reported_as_success(
    monkeypatch,
) -> None:
    async def failing_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        raise TimeoutError("provider timed out")

    monkeypatch.setattr(visual, "recognize_component", failing_recognize)
    deps = _deps(message="Найди похожую видеокарту")
    with pytest.raises(TimeoutError):
        asyncio.run(visual.search_products_by_image(deps, goal="similar", timeout=10.0))
    assert deps.stored_results("catalog").get("catalog_visual_result") is None


def test_visual_search_cancellation_propagates(monkeypatch) -> None:
    async def cancelled_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        raise asyncio.CancelledError()

    monkeypatch.setattr(visual, "recognize_component", cancelled_recognize)
    deps = _deps(message="Найди похожую видеокарту")
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(visual.search_products_by_image(deps, goal="similar", timeout=10.0))


def test_precomputation_runs_once_with_populated_draft_and_previous_results(
    monkeypatch,
) -> None:
    proposal_registry.reset()
    calls = {"recognize": 0}
    ref = product(10, name="ASUS TUF RTX 4070 OC 12GB")

    async def fake_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        calls["recognize"] += 1
        return VisualRecognition(
            recognizable=True,
            category_slug="gpu",
            manufacturer="ASUS",
            model="ASUS TUF RTX 4070 OC 12GB",
            confidence="high",
            search_terms=["asus rtx 4070"],
        )

    async def fake_compare(
        original: Any, candidates: list[tuple[int, Any]], **kwargs: Any
    ) -> VisualComparisonResult:
        return VisualComparisonResult(
            verdicts=[VisualCandidateVerdict(product_id=10, match="similar")]
        )

    async def fake_fetch(url: str | None) -> bytes | None:
        return _png()

    monkeypatch.setattr(visual, "recognize_component", fake_recognize)
    monkeypatch.setattr(visual, "compare_candidates", fake_compare)
    monkeypatch.setattr(visual, "_fetch_cover_bytes", fake_fetch)
    monkeypatch.setattr(
        visual,
        "search_catalog",
        lambda filters, scoped: ProductPage(items=[ref], total=1),
    )
    monkeypatch.setattr(visual, "fetch_references", lambda db, ids: {10: ref})
    monkeypatch.setattr(
        ai_api,
        "get_settings",
        lambda: SimpleNamespace(
            ai_specialist_reserve_seconds=5.0,
            effective_provider_attempt_timeout=45.0,
            effective_specialist_timeout=120.0,
            ai_catalog_request_limit=12,
            ai_catalog_tool_call_limit=25,
            ai_builder_request_limit=20,
            ai_builder_tool_call_limit=40,
            ai_value_request_limit=12,
            ai_value_tool_call_limit=25,
        ),
    )

    record = proposal_registry.register(
        owner_key="guest:owner",
        thread_id="t1",
        draft_id="draft-1",
        editing_build_id=None,
        initial_revision=1,
        baseline_slots=EIGHT_SLOTS,
        operation="new_build",
        allowed_slots=list(EIGHT_SLOTS),
        removal_allowed=False,
        target_slots={slot: pid + 100 for slot, pid in EIGHT_SLOTS.items()},
        total_price_rub=Decimal(80000),
    )
    message = "Покажи похожие в каталоге."
    deps = _deps(
        message=message,
        draft=EIGHT_SLOTS,
        offered=[901, 902],
        pending_proposal_id=record.proposal_id,
    )
    # A previous ordinary catalog search already produced results in this run.
    deps.results.put_catalog_search([product(99, category="storage")])

    context = deps.request_context
    frames = asyncio.run(ai_api._precompute_mandatory_visual(deps, context))
    assert frames and "uxo_visual_preinvoked" in frames[0]
    assert calls["recognize"] == 1
    stored = deps.stored_results("catalog").get("catalog_visual_result")
    assert isinstance(stored, CatalogResult)
    assert stored.reference_source == "visual_search"
    assert [p.product_id for p in stored.products] == [10]

    # A second precomputation in the same request never repeats the operation.
    assert asyncio.run(ai_api._precompute_mandatory_visual(deps, context)) == []
    assert calls["recognize"] == 1
    # And the handler itself reuses the stored result.
    reused = asyncio.run(
        visual.search_products_by_image(deps, goal="similar", timeout=10.0)
    )
    assert calls["recognize"] == 1
    assert reused is stored
    proposal_registry.reset()


def test_precomputation_skips_requests_without_qualifying_photo(monkeypatch) -> None:
    called = {"count": 0}

    async def forbidden(*args: Any, **kwargs: Any) -> CatalogResult:
        called["count"] += 1
        raise AssertionError("visual search must not run")

    monkeypatch.setattr(ai_api, "visual_search_handler", forbidden)
    deps = _deps(message="Покажи похожие в каталоге.", has_image=False)
    assert (
        asyncio.run(ai_api._precompute_mandatory_visual(deps, deps.request_context))
        == []
    )
    assert called["count"] == 0
