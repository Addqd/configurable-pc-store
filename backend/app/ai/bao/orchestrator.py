"""BAO orchestrator: one dialogue, three specialists, delegation only downwards.

Specialists never call each other and the orchestrator never writes: it delegates,
combines the verified results and prepares navigation actions.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from typing import Any, Literal

from pydantic_ai import Agent, RunContext, UsageLimits
from pydantic_ai.models import Model

from app.ai.bao.agents import (
    build_analysis_agent,
    build_editor_agent,
    build_search_agent,
)
from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps, DelegationRejected
from app.ai.bao.navigation import build_navigation
from app.ai.bao.prompt_loader import compose_instructions
from app.ai.bao.references import RefRecord, reference_registry
from app.ai.bao.schemas import (
    AdminReport,
    AnalysisResult,
    AnalysisTask,
    AssortmentReport,
    ChangeInput,
    Destination,
    EditIntent,
    EditResult,
    EventSet,
    Evidence,
    ImageMatches,
    NavigationAction,
    PeriodComparison,
    PriceComparison,
    ProductDetail,
    ProductFilters,
    ProductPerformance,
    ProductSet,
    Ref,
    ReportFilters,
    ReviewAnalysis,
    ReviewSet,
    SalesOverview,
    Scope,
    SearchFilters,
    SearchResult,
    SearchTask,
    ToolResult,
    UserMatches,
)
from app.ai.shared.model import default_model_settings, get_deepseek_model

ORCHESTRATOR_USAGE = UsageLimits(request_limit=10, tool_calls_limit=12)
SPECIALIST_USAGE = UsageLimits(request_limit=12, tool_calls_limit=14)
EXPERT_TIMEOUT_SECONDS = 45.0
MAX_PROMPT_CHARS = 4000


@dataclass(frozen=True)
class BAOAgentSuite:
    orchestrator: Agent[BAODeps, str]
    search: Agent[BAODeps, str]
    analysis: Agent[BAODeps, str]
    editor: Agent[BAODeps, str]


def _specialist_prompt(title: str, payload: dict[str, Any]) -> str:
    text = json.dumps(payload, ensure_ascii=False, default=str, sort_keys=True)
    return f"{title}: {text[:MAX_PROMPT_CHARS]}"


def _resolved_refs(deps: BAODeps, refs: list[Ref] | None) -> list[Ref]:
    """Only refs of the verified owner survive; foreign or expired ones are dropped."""
    valid: list[Ref] = []
    for ref in refs or []:
        if reference_registry.resolve(ref, deps.owner_scope) is not None:
            valid.append(ref)
    return valid


def _wrap_search_result(payload: Any) -> SearchResult | None:
    if isinstance(payload, ProductSet):
        return SearchResult(kind="products", products=payload)
    if isinstance(payload, ProductDetail):
        return SearchResult(kind="product", product=payload)
    if isinstance(payload, ReviewSet):
        return SearchResult(kind="reviews", reviews=payload)
    if isinstance(payload, UserMatches):
        return SearchResult(kind="users", users=payload)
    if isinstance(payload, EventSet):
        return SearchResult(kind="events", events=payload)
    if isinstance(payload, ImageMatches):
        return SearchResult(kind="image", image=payload)
    return None


def _wrap_analysis_result(payload: Any) -> AnalysisResult | None:
    if isinstance(payload, SalesOverview):
        return AnalysisResult(kind="overview", overview=payload)
    if isinstance(payload, PeriodComparison):
        return AnalysisResult(kind="periods", comparison=payload)
    if isinstance(payload, ProductPerformance):
        return AnalysisResult(kind="performance", performance=payload)
    if isinstance(payload, PriceComparison):
        return AnalysisResult(kind="prices", prices=payload)
    if isinstance(payload, AssortmentReport):
        return AnalysisResult(kind="assortment", assortment=payload)
    if isinstance(payload, ReviewAnalysis):
        return AnalysisResult(kind="reviews", reviews=payload)
    if isinstance(payload, AdminReport):
        return AnalysisResult(kind="report", report=payload)
    return None


async def _delegate(
    ctx: RunContext[BAODeps],
    target: Literal["search", "analysis", "editor"],
    prompt: str,
) -> ToolResult[Any]:
    deps = ctx.deps
    try:
        deps.budget.reserve_delegation(target)
    except DelegationRejected as error:
        return ToolResult[Any](status="unavailable", warnings=[error.code])
    suite = get_bao_agent_suite()
    agent = {
        "search": suite.search,
        "analysis": suite.analysis,
        "editor": suite.editor,
    }[target]
    timeout = max(5.0, min(EXPERT_TIMEOUT_SECONDS, deps.budget.remaining() or 5.0))
    success = False
    try:
        await agent.run(
            prompt, deps=deps, usage_limits=SPECIALIST_USAGE, timeout=timeout
        )
        success = True
    except Exception as error:
        deps.budget.complete_delegation(target, success=False)
        return ToolResult[Any](
            status="unavailable",
            warnings=[f"specialist_failed: {type(error).__name__}"],
        )
    finally:
        if target == "search":
            # Only request-owned search photographs end with the search delegation;
            # publication files of a registered proposal must stay alive.
            deps.release_search_attachments()
    deps.budget.complete_delegation(target, success=success)
    recorded = deps.recall(target, "last")
    if recorded is None or not isinstance(recorded, ToolResult):
        return ToolResult[Any](status="unavailable", warnings=["specialist_no_result"])
    payload = recorded.data
    wrapped: Any = None
    if target == "search":
        wrapped = _wrap_search_result(payload)
    elif target == "analysis":
        wrapped = _wrap_analysis_result(payload)
    else:
        wrapped = payload if isinstance(payload, EditResult) else None
    if wrapped is None:
        return ToolResult[Any](
            status=recorded.status,
            data=None,
            refs=list(recorded.refs),
            evidence=list(recorded.evidence),
            applied_filters=dict(recorded.applied_filters),
            warnings=list(recorded.warnings),
            missing_fields=list(recorded.missing_fields),
            next_page=recorded.next_page,
        )
    return ToolResult[Any](
        status=recorded.status,
        data=wrapped,
        refs=list(recorded.refs),
        evidence=list(recorded.evidence),
        applied_filters=dict(recorded.applied_filters),
        warnings=list(recorded.warnings),
        missing_fields=list(recorded.missing_fields),
        next_page=recorded.next_page,
    )


async def delegate_to_search(
    ctx: RunContext[BAODeps],
    task: SearchTask,
    refs: list[Ref] | None = None,
    filters: SearchFilters | None = None,
    image_ref: Ref | None = None,
) -> ToolResult[SearchResult]:
    """Delegate one search package to the Search Agent."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.read")
    deps.note_tool_call("delegate_to_search")
    valid_refs = _resolved_refs(deps, refs)
    warning: list[str] = []
    if refs and len(valid_refs) != len(refs):
        warning.append("some_references_were_rejected")
    effective_image = image_ref or task.image_ref
    prompt = _specialist_prompt(
        f"Search task kind={task.kind}",
        {
            "task": task.model_dump(mode="json", exclude_none=True),
            "refs": valid_refs,
            "filters": filters.model_dump(mode="json", exclude_none=True)
            if filters
            else None,
            "image_ref": effective_image,
            "note": "Call your own search tool for this request and return verified links.",
        },
    )
    result = await _delegate(ctx, "search", prompt)
    result.warnings.extend(warning)
    return result


async def delegate_to_analysis(
    ctx: RunContext[BAODeps],
    task: AnalysisTask,
    scope: Scope | None = None,
    filters: ReportFilters | None = None,
    evidence: list[Ref] | None = None,
) -> ToolResult[AnalysisResult]:
    """Delegate one measurable question to the Analysis Agent."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("delegate_to_analysis")
    prompt = _specialist_prompt(
        f"Analysis task kind={task.kind}",
        {
            "task": task.model_dump(mode="json", exclude_none=True),
            "scope": scope.model_dump(mode="json") if scope else {"kind": "store"},
            "filters": filters.model_dump(mode="json", exclude_none=True)
            if filters
            else None,
            "evidence": _resolved_refs(deps, evidence),
            "note": "Compute with your tools; never invent numbers.",
        },
    )
    return await _delegate(ctx, "analysis", prompt)


async def delegate_to_editor(
    ctx: RunContext[BAODeps],
    intent: EditIntent,
    targets: list[Ref] | None = None,
    changes: ChangeInput | None = None,
    attachments: list[Ref] | None = None,
) -> ToolResult[EditResult]:
    """Delegate one explicit change request to the Editor Agent."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.write")
    deps.note_tool_call("delegate_to_editor")
    prompt = _specialist_prompt(
        f"Edit intent kind={intent.kind}",
        {
            "intent": intent.model_dump(mode="json", exclude_none=True),
            "targets": _resolved_refs(deps, targets),
            "changes": changes.model_dump(mode="json", exclude_none=True)
            if changes
            else None,
            "attachments": _resolved_refs(deps, attachments),
            "note": "Prepare a proposal only; never claim it is saved.",
        },
    )
    return await _delegate(ctx, "editor", prompt)


def _product_navigation_params(payload: Any, filters: dict[str, Any]) -> dict[str, Any]:
    if isinstance(payload, ProductDetail):
        card = payload.product
        return {
            "q": card.sku or card.name,
            "product_id": card.product_id,
            "status": "all",
            "page": 1,
        }
    if isinstance(payload, ImageMatches) and len(payload.candidates) == 1:
        card = payload.candidates[0]
        return {
            "q": card.sku or card.name,
            "product_id": card.product_id,
            "status": "all",
            "page": 1,
        }
    params = {
        key: value
        for key, value in filters.items()
        if key in ProductFilters.model_fields and value is not None
    }
    params.setdefault("page", 1)
    return params


def _navigation_params(
    destination: str, record: RefRecord, focus: RefRecord | None
) -> dict[str, Any]:
    return _navigation_params_for(destination, record.payload, record.filters, focus)


def _navigation_params_for(
    destination: str,
    payload: Any,
    filters: dict[str, Any],
    focus: RefRecord | None = None,
) -> dict[str, Any]:
    filters = dict(filters)
    if destination == "products":
        return _product_navigation_params(payload, filters)
    if destination == "user":
        focus_id = None
        if isinstance(payload, UserMatches):
            focus_id = payload.focus_user_id or (
                payload.items[0].user_id if len(payload.items) == 1 else None
            )
        if (
            focus_id is None
            and focus is not None
            and isinstance(focus.payload, UserMatches)
        ):
            focus_id = focus.payload.focus_user_id
        return {"focus_user_id": focus_id}
    if destination == "reviews":
        params: dict[str, Any] = {}
        if isinstance(payload, ReviewSet) and len(payload.items) == 1:
            params["focus_review_id"] = payload.items[0].review_id
            params["product_id"] = payload.items[0].product_id
            params["status"] = "all"
            return params
        if isinstance(payload, ReviewAnalysis):
            source = payload.filters
            params = {
                "product_id": source.product_id,
                "status": source.status,
                "source": source.source,
                "min_rating": source.min_rating,
                "max_rating": source.max_rating,
                "date_from": source.date_from.isoformat() if source.date_from else None,
                "date_to": source.date_to.isoformat() if source.date_to else None,
                "has_reply": source.has_reply,
                "q": source.q,
                "page": 1,
            }
            return {key: value for key, value in params.items() if value is not None}
        for key in (
            "product_id",
            "status",
            "source",
            "q",
            "min_rating",
            "max_rating",
            "date_from",
            "date_to",
            "has_reply",
        ):
            if filters.get(key) is not None:
                params[key] = filters[key]
        params.setdefault("status", "all")
        params.setdefault("page", 1)
        return params
    if destination == "events":
        params = {
            key: value
            for key, value in filters.items()
            if key
            in (
                "q",
                "category",
                "outcome",
                "event_type",
                "actor_user_id",
                "target_type",
                "target_id",
                "date_from",
                "date_to",
            )
            and value is not None
        }
        params.setdefault("page", 1)
        return params
    # analytics_chart / analytics_report
    params = {"page": 1}
    if isinstance(payload, SalesOverview):
        params.update(
            {
                "view": "overview",
                "date_from": payload.period.date_from.isoformat(),
                "date_to": payload.period.date_to.isoformat(),
                "granularity": payload.granularity,
                "metric": filters.get("metric")
                or (payload.metrics[0].metric if payload.metrics else "revenue"),
            }
        )
    elif isinstance(payload, PeriodComparison):
        params.update(
            {
                "view": "overview",
                "report": "period_comparison",
                "metric": payload.metric,
                "date_from": payload.current.date_from.isoformat(),
                "date_to": payload.current.date_to.isoformat(),
                "base_from": payload.baseline.date_from.isoformat(),
                "base_to": payload.baseline.date_to.isoformat(),
            }
        )
    elif isinstance(payload, ProductPerformance):
        params.update(
            {
                "view": "products",
                "product_ids": [item.product_id for item in payload.products],
                "metric": filters.get("metric") or "sold_units",
                "date_from": payload.period.date_from.isoformat(),
                "date_to": payload.period.date_to.isoformat(),
                "granularity": payload.granularity,
            }
        )
        if len(payload.products) == 1:
            params["focus_product_id"] = payload.products[0].product_id
    elif isinstance(payload, AdminReport):
        params.update({"view": "overview", "report": "summary"})
        applied = payload.filters
        if applied.period:
            params["date_from"] = applied.period.date_from.isoformat()
            params["date_to"] = applied.period.date_to.isoformat()
        if applied.baseline:
            params["base_from"] = applied.baseline.date_from.isoformat()
            params["base_to"] = applied.baseline.date_to.isoformat()
        if applied.metric:
            params["metric"] = applied.metric
        if applied.category:
            params["category"] = applied.category
        if applied.manufacturer:
            params["manufacturer"] = applied.manufacturer
        if applied.sort:
            params["sort"] = applied.sort
        if applied.threshold is not None:
            params["threshold"] = applied.threshold
        if applied.sections:
            params["sections"] = list(applied.sections)
        if payload.scope.ids:
            params["view"] = "products"
            params["product_ids"] = payload.scope.ids
    elif isinstance(payload, AssortmentReport):
        params.update(
            {
                "view": "products",
                "report": "assortment",
                "sections": ["assortment"],
                "threshold": payload.threshold,
            }
        )
        if payload.period:
            params["date_from"] = payload.period.date_from.isoformat()
            params["date_to"] = payload.period.date_to.isoformat()
        if payload.filters.category:
            params["category"] = payload.filters.category
        if payload.filters.manufacturer:
            params["manufacturer"] = payload.filters.manufacturer
    elif isinstance(payload, PriceComparison):
        params.update(
            {
                "view": "products",
                "product_ids": [row.product_id for row in payload.rows],
                "report": "prices",
            }
        )
    else:
        params.update({"view": "overview"})
    params.pop("page", None)
    return {key: value for key, value in params.items() if value is not None}


def prepare_admin_navigation(
    ctx: RunContext[BAODeps],
    destination: Destination,
    result_ref: Ref,
    focus_ref: Ref | None = None,
) -> ToolResult[NavigationAction]:
    """Prepare one typed navigation action from a verified result."""
    deps = ctx.deps
    require_capability(deps.admin, "analytics.read")
    deps.note_tool_call("prepare_admin_navigation")
    record = reference_registry.resolve(result_ref, deps.owner_scope)
    if record is None:
        return ToolResult[NavigationAction](
            status="unavailable", warnings=["reference_unavailable"]
        )
    focus = (
        reference_registry.resolve(focus_ref, deps.owner_scope) if focus_ref else None
    )
    try:
        params = _navigation_params(destination, record, focus)
    except Exception:
        return ToolResult[NavigationAction](
            status="unavailable", warnings=["unsupported_result"]
        )
    title = None
    if isinstance(record.payload, ProductDetail):
        title = record.payload.product.name
    action = build_navigation(destination, params, title=title)
    ref = reference_registry.register(
        kind="navigation",
        owner=deps.owner_scope,
        payload=action,
        filters={"destination": destination},
    ).ref
    result = ToolResult[NavigationAction](
        status="ok" if action.state == "ready" else "unavailable",
        data=action,
        refs=[ref],
        evidence=[Evidence(source="navigation_map", at=datetime.now(UTC))],
        applied_filters={"destination": destination, **action.params},
        warnings=[] if action.state == "ready" else ["unsupported_filter"],
    )
    deps.remember_navigation(result)
    return result


def default_reviews_navigation(
    deps: BAODeps, payload: Any, filters: dict[str, Any]
) -> ToolResult[NavigationAction] | None:
    """Typed navigation for a verified review result the model did not turn into a button.

    The destination and the filters come only from the verified server result: the
    model still chooses the wording of the answer, while an actionable transition to
    the list it just quoted (or to the concrete review) is always offered.
    """
    try:
        params = _navigation_params_for("reviews", payload, filters, None)
    except Exception:  # pragma: no cover - defensive: unsupported result shape
        return None
    action = build_navigation("reviews", params)
    if action.state != "ready":
        return None
    ref = reference_registry.register(
        kind="navigation",
        owner=deps.owner_scope,
        payload=action,
        filters={"destination": "reviews"},
    ).ref
    return ToolResult[NavigationAction](
        status="ok",
        data=action,
        refs=[ref],
        evidence=[Evidence(source="navigation_map", at=datetime.now(UTC))],
        applied_filters={"destination": "reviews", **action.params},
    )


def build_orchestrator_agent(model: Model) -> Agent[BAODeps, str]:
    agent: Agent[BAODeps, str] = Agent(
        model,
        deps_type=BAODeps,
        instructions=compose_instructions("orchestrator.md"),
        model_settings=default_model_settings(),
        retries=0,
    )
    agent.tool(delegate_to_search)
    agent.tool(delegate_to_analysis)
    agent.tool(delegate_to_editor)
    agent.tool(prepare_admin_navigation)
    return agent


def build_agent_suite(model: Model) -> BAOAgentSuite:
    return BAOAgentSuite(
        orchestrator=build_orchestrator_agent(model),
        search=build_search_agent(model),
        analysis=build_analysis_agent(model),
        editor=build_editor_agent(model),
    )


@lru_cache(maxsize=1)
def get_bao_agent_suite() -> BAOAgentSuite:
    return build_agent_suite(get_deepseek_model())


def clear_bao_agent_cache() -> None:
    get_bao_agent_suite.cache_clear()


__all__ = [
    "EXPERT_TIMEOUT_SECONDS",
    "ORCHESTRATOR_USAGE",
    "SPECIALIST_USAGE",
    "BAOAgentSuite",
    "build_agent_suite",
    "build_orchestrator_agent",
    "clear_bao_agent_cache",
    "delegate_to_analysis",
    "delegate_to_editor",
    "delegate_to_search",
    "get_bao_agent_suite",
    "prepare_admin_navigation",
]
