"""Registration of the 22 BAO application tools on their designated agents.

Each specialist agent receives **only** its own four/five/six tools, and the
orchestrator receives only its four own tools (three delegations plus navigation).
An Editor tool is never exposed to the Search or Analysis agents, and no write
capable function is registered anywhere: the Editor only prepares a proposal.
"""

from __future__ import annotations

import functools
import inspect
from collections.abc import Callable
from typing import Any

from pydantic_ai import Agent
from pydantic_ai.models import Model

from app.ai.bao.dependencies import BAODeps
from app.ai.bao.prompt_loader import compose_instructions
from app.ai.bao.skills.analysis.analyze_product_performance.handler import (
    analyze_product_performance,
)
from app.ai.bao.skills.analysis.analyze_reviews.handler import analyze_reviews
from app.ai.bao.skills.analysis.compare_catalog_prices.handler import (
    compare_catalog_prices,
)
from app.ai.bao.skills.analysis.compare_sales_periods.handler import (
    compare_sales_periods,
)
from app.ai.bao.skills.analysis.compose_admin_report.handler import compose_admin_report
from app.ai.bao.skills.analysis.get_sales_overview.handler import get_sales_overview
from app.ai.bao.skills.analysis.inspect_assortment.handler import inspect_assortment
from app.ai.bao.skills.editor.get_product_editor_context.handler import (
    get_product_editor_context,
)
from app.ai.bao.skills.editor.prepare_bulk_product_change.handler import (
    prepare_bulk_product_change,
)
from app.ai.bao.skills.editor.prepare_gallery_change.handler import (
    prepare_gallery_change,
)
from app.ai.bao.skills.editor.prepare_product_change.handler import (
    prepare_product_change,
)
from app.ai.bao.skills.editor.prepare_review_change.handler import prepare_review_change
from app.ai.bao.skills.search.find_admin_events.handler import find_admin_events
from app.ai.bao.skills.search.find_admin_products.handler import find_admin_products
from app.ai.bao.skills.search.find_admin_reviews.handler import find_admin_reviews
from app.ai.bao.skills.search.find_admin_users.handler import find_admin_users
from app.ai.bao.skills.search.get_admin_product.handler import get_admin_product
from app.ai.bao.skills.search.identify_admin_product_by_image.handler import (
    identify_admin_product_by_image,
)
from app.ai.shared.model import default_model_settings

SEARCH_TOOLS: tuple[Callable[..., Any], ...] = (
    find_admin_products,
    get_admin_product,
    find_admin_reviews,
    find_admin_users,
    find_admin_events,
    identify_admin_product_by_image,
)

ANALYSIS_TOOLS: tuple[Callable[..., Any], ...] = (
    get_sales_overview,
    compare_sales_periods,
    analyze_product_performance,
    compare_catalog_prices,
    inspect_assortment,
    analyze_reviews,
    compose_admin_report,
)

EDITOR_TOOLS: tuple[Callable[..., Any], ...] = (
    get_product_editor_context,
    prepare_product_change,
    prepare_bulk_product_change,
    prepare_review_change,
    prepare_gallery_change,
)

TOOL_NAMES: dict[str, tuple[str, ...]] = {
    "search": tuple(tool.__name__ for tool in SEARCH_TOOLS),
    "analysis": tuple(tool.__name__ for tool in ANALYSIS_TOOLS),
    "editor": tuple(tool.__name__ for tool in EDITOR_TOOLS),
}


def _record(role: str, name: str, ctx: Any, result: Any) -> Any:
    """Remember the last verified tool result of a specialist for the delegation."""
    if result is not None:
        ctx.deps.remember(role, "last", result)
        ctx.deps.remember(role, f"last:{name}", result)
    return result


def _recording(role: str, func: Callable[..., Any]) -> Callable[..., Any]:
    """Record the resolved tool result of one specialist handler.

    Handlers may be synchronous (blocking database reads run off the event loop
    by the framework) or asynchronous. An asynchronous handler is awaited and its
    resolved value is recorded - a coroutine object is never stored, because the
    orchestrator reads the recorded result after the specialist run finished.
    """
    name = getattr(func, "__name__", "tool")
    if name == "wrapper":  # pragma: no cover - defensive
        return func

    if inspect.iscoroutinefunction(func):

        @functools.wraps(func)
        async def async_wrapper(ctx: Any, *args: Any, **kwargs: Any) -> Any:
            resolved = await func(ctx, *args, **kwargs)
            return _record(role, name, ctx, resolved)

        return async_wrapper

    @functools.wraps(func)
    def wrapper(ctx: Any, *args: Any, **kwargs: Any) -> Any:
        result = func(ctx, *args, **kwargs)
        if inspect.isawaitable(result):
            return _await_and_record(role, name, ctx, result)
        return _record(role, name, ctx, result)

    return wrapper


async def _await_and_record(role: str, name: str, ctx: Any, awaitable: Any) -> Any:
    """Await a handler that returned an awaitable and record the resolved value."""
    resolved = await awaitable
    return _record(role, name, ctx, resolved)


def _base_agent(model: Model, role_prompt: str) -> Agent[BAODeps, str]:
    return Agent(
        model,
        deps_type=BAODeps,
        instructions=compose_instructions(role_prompt),
        model_settings=default_model_settings(),
        retries=0,
    )


def build_search_agent(model: Model) -> Agent[BAODeps, str]:
    agent = _base_agent(model, "search.md")
    for tool in SEARCH_TOOLS:
        agent.tool(_recording("search", tool))
    return agent


def build_analysis_agent(model: Model) -> Agent[BAODeps, str]:
    agent = _base_agent(model, "analysis.md")
    for tool in ANALYSIS_TOOLS:
        agent.tool(_recording("analysis", tool))
    return agent


def build_editor_agent(model: Model) -> Agent[BAODeps, str]:
    agent = _base_agent(model, "editor.md")
    for tool in EDITOR_TOOLS:
        agent.tool(_recording("editor", tool))
    return agent


__all__ = [
    "ANALYSIS_TOOLS",
    "EDITOR_TOOLS",
    "SEARCH_TOOLS",
    "TOOL_NAMES",
    "build_analysis_agent",
    "build_editor_agent",
    "build_search_agent",
]
