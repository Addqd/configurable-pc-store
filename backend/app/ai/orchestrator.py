"""UXO root orchestrator and the shared four-agent suite.

The orchestrator talks directly to the customer and delegates selectively through
four model-visible tools. Specialists are real PydanticAI agents using the same
DeepSeek model and the same request dependencies.

Timeout hierarchy (verified against PydanticAI 2.83 semantics):
* the outer `dispatch_request(timeout=...)` bounds the whole run (default 60 s);
* an orchestrator delegation tool has `tool_timeout=40` s;
* a nested specialist run receives `timeout = min(remaining - reserve, 35)` s;
* specialist tools have 20/25/15 s per-tool timeouts;
* each provider attempt has `timeout=min(run_timeout, 25)` s and no SDK retries.

A rejected delegation returns `invoked=False`, so the UI never renders a second
meaningless failed-specialist row for an attempt that never started.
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
from app.ai.guards import DelegationRejected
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
from app.ai.skills.orchestrator.agent_coordination.handler import (
    complete_delegation,
    ensure_delegation_allowed,
)
from app.ai.skills.orchestrator.intent_routing.handler import classify_intent
from app.ai.skills.orchestrator.store_consultation.handler import (
    get_store_info as store_info_handler,
)
from app.schemas.build import VALID_SLOTS

SPECIALIST_USAGE = UsageLimits(request_limit=4, tool_calls_limit=6)
ORCHESTRATOR_TOOL_TIMEOUT = 40.0
MAX_NESTED_RUN_SECONDS = 35.0
NESTED_RESERVE_SECONDS = 5.0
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
        "Answer in the customer's language and use only tools for live data. "
        "Never repeat a failed or already completed specialist delegation in the same run."
    )


def _nested_timeout(ctx: RunContext[UXODeps]) -> float:
    """Total deadline passed to one nested specialist run."""
    remaining = ctx.deps.budget.remaining()
    return max(1.0, min(remaining - NESTED_RESERVE_SECONDS, MAX_NESTED_RUN_SECONDS))


def _delegation_prompt(
    target: str, task: CatalogTask | BuilderTask | ValueTask, locale: str
) -> str:
    return (
        f"Customer request for the {target} specialist.\n"
        f"Task: {task.goal}\n"
        f"Structured task: {task.model_dump_json()}\n"
        f"Reply language: {locale}"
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
        tool_timeout=ORCHESTRATOR_TOOL_TIMEOUT,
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
        except DelegationRejected as exc:
            logger.warning(
                "uxo_delegation_rejected run_id=%s target=catalog code=%s",
                ctx.deps.run_id,
                exc.code,
            )
            return CatalogResult(invoked=False, error=tool_error_from(exc))
        except Exception as exc:
            return CatalogResult(invoked=False, error=tool_error_from(exc))
        try:
            result = await catalog.run(
                _delegation_prompt("Catalog", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=SPECIALIST_USAGE,
                timeout=_nested_timeout(ctx),
            )
            output = result.output
            if output.error is not None:
                complete_delegation(ctx.deps.budget, "catalog", success=False)
                logger.warning(
                    "uxo_delegate_error run_id=%s target=catalog kind=%s elapsed=%.2f",
                    ctx.deps.run_id,
                    output.error.kind,
                    ctx.deps.budget.elapsed(),
                )
            else:
                complete_delegation(ctx.deps.budget, "catalog", success=True)
            return output
        except Exception as exc:
            complete_delegation(ctx.deps.budget, "catalog", success=False)
            error = tool_error_from(
                exc,
                run_id=ctx.deps.run_id,
                stage="delegate_to_catalog",
                target="catalog",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=catalog kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return CatalogResult(invoked=True, error=error)

    @orchestrator.tool
    async def delegate_to_builder(
        ctx: RunContext[UXODeps], task: BuilderTask
    ) -> BuilderResult:
        """Delegate build creation/review/upgrade/rollback to the Builder specialist."""
        try:
            ensure_delegation_allowed(ctx.deps.budget, "builder")
        except DelegationRejected as exc:
            logger.warning(
                "uxo_delegation_rejected run_id=%s target=builder code=%s",
                ctx.deps.run_id,
                exc.code,
            )
            return BuilderResult(invoked=False, error=tool_error_from(exc))
        except Exception as exc:
            return BuilderResult(invoked=False, error=tool_error_from(exc))
        try:
            result = await builder.run(
                _delegation_prompt("Builder", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=SPECIALIST_USAGE,
                timeout=_nested_timeout(ctx),
            )
            output = result.output
            if output.error is not None:
                complete_delegation(ctx.deps.budget, "builder", success=False)
                logger.warning(
                    "uxo_delegate_error run_id=%s target=builder kind=%s elapsed=%.2f",
                    ctx.deps.run_id,
                    output.error.kind,
                    ctx.deps.budget.elapsed(),
                )
            else:
                complete_delegation(ctx.deps.budget, "builder", success=True)
            return output
        except Exception as exc:
            complete_delegation(ctx.deps.budget, "builder", success=False)
            error = tool_error_from(
                exc,
                run_id=ctx.deps.run_id,
                stage="delegate_to_builder",
                target="builder",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=builder kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return BuilderResult(invoked=True, error=error)

    @orchestrator.tool
    async def delegate_to_value(
        ctx: RunContext[UXODeps], task: ValueTask
    ) -> ValueResult:
        """Delegate quantitative price/budget assessment to the Value specialist."""
        try:
            ensure_delegation_allowed(ctx.deps.budget, "value")
        except DelegationRejected as exc:
            logger.warning(
                "uxo_delegation_rejected run_id=%s target=value code=%s",
                ctx.deps.run_id,
                exc.code,
            )
            return ValueResult(invoked=False, error=tool_error_from(exc))
        except Exception as exc:
            return ValueResult(invoked=False, error=tool_error_from(exc))
        try:
            result = await value.run(
                _delegation_prompt("Value", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=SPECIALIST_USAGE,
                timeout=_nested_timeout(ctx),
            )
            output = result.output
            if output.error is not None:
                complete_delegation(ctx.deps.budget, "value", success=False)
                logger.warning(
                    "uxo_delegate_error run_id=%s target=value kind=%s elapsed=%.2f",
                    ctx.deps.run_id,
                    output.error.kind,
                    ctx.deps.budget.elapsed(),
                )
            else:
                complete_delegation(ctx.deps.budget, "value", success=True)
            return output
        except Exception as exc:
            complete_delegation(ctx.deps.budget, "value", success=False)
            error = tool_error_from(
                exc,
                run_id=ctx.deps.run_id,
                stage="delegate_to_value",
                target="value",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=value kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return ValueResult(invoked=True, error=error)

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
    "get_agent_suite",
]
