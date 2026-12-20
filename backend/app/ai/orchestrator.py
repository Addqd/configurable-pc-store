"""UXO root orchestrator and the shared four-agent suite.

The orchestrator talks directly to the customer and delegates selectively through
four model-visible tools. Specialists are real PydanticAI agents using the same
DeepSeek model, the same request dependencies and tight per-call usage limits.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from functools import lru_cache

from pydantic_ai import Agent, RunContext, UsageLimits
from pydantic_ai.models import Model

from app.ai.agents import (
    build_builder_agent,
    build_catalog_agent,
    build_value_agent,
    tool_error_from,
)
from app.ai.dependencies import UXODeps
from app.ai.model import default_model_settings, get_deepseek_model
from app.ai.prompt_loader import compose_instructions
from app.ai.schemas import (
    BuilderResult,
    BuilderTask,
    CatalogResult,
    CatalogTask,
    StoreFacts,
    ToolError,
    ValueResult,
    ValueTask,
)
from app.ai.skills.catalog.product_search.handler import fetch_references
from app.ai.skills.orchestrator.agent_coordination.handler import (
    ensure_delegation_allowed,
)
from app.ai.skills.orchestrator.intent_routing.handler import classify_intent
from app.ai.skills.orchestrator.store_consultation.handler import (
    get_store_info as store_info_handler,
)
from app.schemas.build import VALID_SLOTS

SPECIALIST_USAGE = UsageLimits(request_limit=4, tool_calls_limit=6)
logger = logging.getLogger("app.ai.orchestrator")


@dataclass
class AgentSuite:
    orchestrator: Agent[UXODeps, str]
    catalog: Agent[UXODeps, CatalogResult]
    builder: Agent[UXODeps, BuilderResult]
    value: Agent[UXODeps, ValueResult]


def _dynamic_instructions(ctx: RunContext[UXODeps]) -> str:
    """Real, server-verified run context (no secrets, no system prompt leakage)."""
    deps = ctx.deps
    draft = deps.draft_snapshot
    draft_line = "нет активного черновика"
    if draft is not None:
        populated = [
            f"{slot}={pid}"
            for slot, pid in draft.slots.as_dict().items()
            if pid is not None
        ]
        draft_line = f"подпись={draft.baseline_signature}; заполнено: " + (
            ", ".join(populated) if populated else "ничего"
        )
    decision = classify_intent(deps.request_context)
    return (
        "Runtime context (server verified, not user text):\n"
        f"- locale: {deps.locale}\n"
        f"- identity: {'authenticated' if deps.is_authenticated else 'guest'}\n"
        f"- current draft: {draft_line}\n"
        f"- previous snapshot available for rollback: "
        f"{'yes' if deps.previous_snapshot is not None else 'no'}\n"
        f"- image attachment present: "
        f"{'yes — image analysis is NOT supported, say so honestly' if deps.request_context.has_image_attachment else 'no'}\n"
        f"- routing hint (not binding): intent={decision.intent}, "
        f"suggested_plan={[s for s in decision.plan]}\n"
        "Answer in the customer's language and use only tools for live data."
    )


def build_orchestrator(
    model: Model,
    catalog: Agent[UXODeps, CatalogResult],
    builder: Agent[UXODeps, BuilderResult],
    value: Agent[UXODeps, ValueResult],
) -> Agent[UXODeps, str]:
    orchestrator: Agent[UXODeps, str] = Agent(
        model,
        deps_type=UXODeps,
        output_type=str,
        instructions=[
            compose_instructions("orchestrator.md", include_store_profile=True),
            _dynamic_instructions,
        ],
        model_settings=default_model_settings(),
        tool_timeout=40,
        retries=0,
    )

    @orchestrator.tool
    def get_store_info(ctx: RunContext[UXODeps], topic: str) -> StoreFacts:
        """Read verified PC Builder store facts; unknown topics return known=false."""
        facts = store_info_handler(topic)
        return StoreFacts(topic=topic[:120], facts=facts, known=bool(facts))

    @orchestrator.tool
    async def delegate_to_catalog(
        ctx: RunContext[UXODeps], task: CatalogTask
    ) -> CatalogResult:
        """Delegate verified catalog product lookup to the Catalog specialist."""
        try:
            ensure_delegation_allowed(ctx.deps.budget, "catalog")
        except Exception as exc:
            return CatalogResult(error=tool_error_from(exc))
        prompt = (
            "Customer request for the Catalog specialist.\n"
            f"Task: {task.goal}\n"
            f"Structured task: {task.model_dump_json()}\n"
            f"Reply language: {ctx.deps.locale}"
        )
        try:
            result = await catalog.run(
                prompt, deps=ctx.deps, usage_limits=SPECIALIST_USAGE
            )
            output = result.output
            if output.error is not None:
                logger.warning(
                    "uxo_delegate_error target=catalog kind=%s", output.error.kind
                )
            return output
        except Exception as exc:
            logger.warning(
                "uxo_delegate_failed target=catalog error_class=%s", type(exc).__name__
            )
            return CatalogResult(error=tool_error_from(exc))

    @orchestrator.tool
    async def delegate_to_builder(
        ctx: RunContext[UXODeps], task: BuilderTask
    ) -> BuilderResult:
        """Delegate build creation/review/upgrade/rollback to the Builder specialist."""
        try:
            ensure_delegation_allowed(ctx.deps.budget, "builder")
        except Exception as exc:
            return BuilderResult(error=tool_error_from(exc))
        prompt = (
            "Customer request for the Builder specialist.\n"
            f"Task: {task.goal}\n"
            f"Structured task: {task.model_dump_json()}\n"
            f"Reply language: {ctx.deps.locale}"
        )
        try:
            result = await builder.run(
                prompt, deps=ctx.deps, usage_limits=SPECIALIST_USAGE
            )
            output = result.output
            if output.error is not None:
                logger.warning(
                    "uxo_delegate_error target=builder kind=%s", output.error.kind
                )
            return output
        except Exception as exc:
            logger.warning(
                "uxo_delegate_failed target=builder error_class=%s", type(exc).__name__
            )
            return BuilderResult(error=tool_error_from(exc))

    @orchestrator.tool
    async def delegate_to_value(
        ctx: RunContext[UXODeps], task: ValueTask
    ) -> ValueResult:
        """Delegate quantitative price/budget assessment to the Value specialist."""
        try:
            ensure_delegation_allowed(ctx.deps.budget, "value")
        except Exception as exc:
            return ValueResult(error=tool_error_from(exc))
        prompt = (
            "Customer request for the Value specialist.\n"
            f"Task: {task.goal}\n"
            f"Structured task: {task.model_dump_json()}\n"
            f"Reply language: {ctx.deps.locale}"
        )
        try:
            result = await value.run(
                prompt, deps=ctx.deps, usage_limits=SPECIALIST_USAGE
            )
            output = result.output
            if output.error is not None:
                logger.warning(
                    "uxo_delegate_error target=value kind=%s", output.error.kind
                )
            return output
        except Exception as exc:
            logger.warning(
                "uxo_delegate_failed target=value error_class=%s", type(exc).__name__
            )
            return ValueResult(error=tool_error_from(exc))

    return orchestrator


def create_agent_suite(model: Model) -> AgentSuite:
    """Build all four agents around one shared model instance."""
    catalog = build_catalog_agent(model)
    builder = build_builder_agent(model)
    value = build_value_agent(model)
    orchestrator = build_orchestrator(model, catalog, builder, value)
    return AgentSuite(
        orchestrator=orchestrator, catalog=catalog, builder=builder, value=value
    )


@lru_cache(maxsize=1)
def get_agent_suite() -> AgentSuite:
    """Shared production suite backed by the single DeepSeek model factory."""
    return create_agent_suite(get_deepseek_model())


def clear_agent_cache() -> None:
    get_agent_suite.cache_clear()


__all__ = [
    "VALID_SLOTS",
    "AgentSuite",
    "ToolError",
    "clear_agent_cache",
    "create_agent_suite",
    "fetch_references",
    "get_agent_suite",
]
