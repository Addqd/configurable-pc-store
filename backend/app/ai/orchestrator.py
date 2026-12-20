"""UXO root orchestrator and the shared four-agent suite.

The orchestrator talks directly to the customer and delegates selectively through
four model-visible tools. Specialists are real PydanticAI agents using the same
DeepSeek model and the same request dependencies.

Execution policy (independently configurable per agent, verified against
PydanticAI 2.83 `UsageLimits`/`RunUsage` semantics):
* nested specialist runs use their OWN usage counters (independent accounting);
* one request-wide `RunBudget` bounds the aggregate of all agents (requests,
  tool calls, wall clock) so independent limits cannot multiply without bound;
* timeout hierarchy: whole run 180 s -> delegation tool 135 s -> specialist run
  120 s -> per-tool 20/25/15 s -> provider attempt inside the remaining deadline.

A rejected delegation returns `invoked=False`, so the UI never renders a second
meaningless failed-specialist row for an attempt that never started. Validated
backend results are stored request-scoped and survive a later model failure
(honest `partial` status instead of a lost proposal).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from typing import Any, Literal

from pydantic_ai import Agent, RunContext
from pydantic_ai.models import Model

from app.ai.agents import (
    build_builder_agent,
    build_catalog_agent,
    build_value_agent,
    tool_error_from,
)
from app.ai.dependencies import UXODeps
from app.ai.guards import (
    AgentLimits,
    DelegationRejected,
    ModelCallDiagnostics,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.model import default_model_settings, get_deepseek_model
from app.ai.prompt_loader import compose_instructions
from app.ai.requirements import parse_requirements
from app.ai.schemas import (
    BuildChangeSet,
    BuilderResult,
    BuilderTask,
    BuildProposal,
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
from app.core.security import get_settings
from app.schemas.build import VALID_SLOTS

logger = logging.getLogger("app.ai.orchestrator")
SpecialistName = Literal["catalog", "builder", "value"]


def specialist_limits(agent: SpecialistName) -> AgentLimits:
    """Independent bounded policy of one specialist (settings-driven)."""
    settings = get_settings()
    if agent == "catalog":
        return AgentLimits(
            agent="catalog",
            request_limit=settings.ai_catalog_request_limit,
            tool_calls_limit=settings.ai_catalog_tool_call_limit,
        )
    if agent == "builder":
        return AgentLimits(
            agent="builder",
            request_limit=settings.ai_builder_request_limit,
            tool_calls_limit=settings.ai_builder_tool_call_limit,
        )
    return AgentLimits(
        agent="value",
        request_limit=settings.ai_value_request_limit,
        tool_calls_limit=settings.ai_value_tool_call_limit,
    )


def orchestrator_limits() -> AgentLimits:
    settings = get_settings()
    return AgentLimits(
        agent="orchestrator",
        request_limit=settings.ai_run_request_limit,
        tool_calls_limit=settings.ai_run_tool_call_limit,
    )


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
    context_message = deps.request_context
    if context_message.hard_total_budget_rub is not None:
        budget_line = (
            "- explicit customer maximum budget: "
            f"{context_message.hard_total_budget_rub} RUB for the whole configuration "
            "— hard constraint, never exceed, drop or change it; pass it unchanged "
            "as the task budget_rub\n"
        )
    elif context_message.hard_budget_rub is not None:
        budget_line = (
            "- explicit customer maximum budget: "
            f"{context_message.hard_budget_rub} RUB for the named component "
            "— hard constraint, never exceed, drop or change it; pass it unchanged "
            "as the task budget_rub\n"
        )
    else:
        budget_line = "- explicit customer maximum budget: none\n"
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
        f"{budget_line}"
        f"- reply language: {deps.locale}; write every customer-visible sentence "
        "entirely in this language\n"
        "Answer in the customer's language and use only tools for live data. "
        "Do not write any customer-visible text before or between tool calls; "
        "produce one final coherent answer after the specialist results. "
        "Never repeat a failed or already completed specialist delegation in the same run."
    )


def _note(locale: str, ru: str, en: str) -> str:
    return en if locale == "en" else ru


def _budget_amount(value: Decimal) -> str:
    return f"{value.quantize(Decimal(1))} ₽"


def _normalized_task_budget(
    ctx: RunContext[UXODeps], task: BuilderTask
) -> Decimal | None:
    """Authoritative budget for one BuilderTask.

    The explicit customer maximum always wins, so the model can neither raise
    nor drop it; a soft model/purpose amount is only used when the customer
    stated no hard maximum.
    """
    context = ctx.deps.request_context
    if task.action == "new_build":
        if context.hard_total_budget_rub is not None:
            return context.hard_total_budget_rub
        parsed = parse_requirements(task.purpose).max_budget_rub
        soft = [
            value
            for value in (task.budget_rub, parsed)
            if value is not None and value > 0
        ]
        return min(soft) if soft else None
    if context.hard_budget_rub is not None:
        return context.hard_budget_rub
    return task.budget_rub


def _sanitize_builder_result(
    ctx: RunContext[UXODeps], output: BuilderResult
) -> BuilderResult:
    """Keep only server-verified structured payloads that respect the budget.

    A proposal or change set is accepted only when it matches the payload the
    deterministic tool stored for this run; its total is recalculated from
    authoritative catalog prices and, when the customer stated an explicit
    maximum, an over-budget or incomplete payload is removed and replaced by an
    honest note instead of being presented as the compliant recommendation.
    """
    stored = ctx.deps.stored_results("builder")
    stored_proposal = stored.get("build_proposal")
    stored_changeset = stored.get("build_changeset")
    context = ctx.deps.request_context
    hard_total = context.hard_total_budget_rub
    locale = ctx.deps.locale

    notes = list(output.notes)
    status = output.status
    updates: dict[str, Any] = {}

    proposal = output.build_proposal
    if proposal is not None:
        if (
            isinstance(stored_proposal, BuildProposal)
            and stored_proposal.proposal_id == proposal.proposal_id
        ):
            proposal = stored_proposal
        else:
            proposal = None
            notes.append(
                _note(
                    locale,
                    "Предложение не подтверждено сервером и не показано.",
                    "The proposal was not confirmed by the server and is not shown.",
                )
            )
        if proposal is not None:
            total = sum(
                (
                    item.product.price_rub
                    for item in proposal.items
                    if item.product_id is not None and item.product is not None
                ),
                Decimal(0),
            )
            proposal = proposal.model_copy(update={"total_price_rub": total})
            if hard_total is not None and (
                proposal.missing_slots or total > hard_total
            ):
                notes.append(
                    _note(
                        locale,
                        "Найденная конфигурация не укладывается в заданный максимум "
                        f"{_budget_amount(hard_total)} ₽ или неполна и не показывается "
                        "как готовая рекомендация. Уточните у клиента, готов ли он "
                        "увеличить бюджет.",
                        "The found configuration does not fit the explicit maximum of "
                        f"{_budget_amount(hard_total)} or is incomplete, so it is not "
                        "shown as a ready recommendation. Ask the customer whether they "
                        "agree to increase the budget.",
                    )
                )
                proposal = None
                status = "clarification"
        updates["build_proposal"] = proposal

    changeset = output.build_changeset
    if changeset is not None:
        if (
            isinstance(stored_changeset, BuildChangeSet)
            and stored_changeset.proposal_id == changeset.proposal_id
        ):
            changeset = stored_changeset
        else:
            changeset = None
            notes.append(
                _note(
                    locale,
                    "Набор изменений не подтверждён сервером и не показан.",
                    "The change set was not confirmed by the server and is not shown.",
                )
            )
        if (
            changeset is not None
            and hard_total is not None
            and changeset.total_after is not None
            and changeset.total_after > hard_total
        ):
            notes.append(
                _note(
                    locale,
                    "Предложенные изменения превышают заданный максимум "
                    f"{_budget_amount(hard_total)} ₽ и не показываются как готовая "
                    "рекомендация. Уточните у клиента, готов ли он увеличить бюджет.",
                    "The proposed changes exceed the explicit maximum of "
                    f"{_budget_amount(hard_total)}, so they are not shown as a ready "
                    "recommendation. Ask the customer whether they agree to increase "
                    "the budget.",
                )
            )
            changeset = None
            status = "clarification"
        updates["build_changeset"] = changeset

    if not updates and status == output.status and notes == list(output.notes):
        return output
    updates["notes"] = notes[-6:]
    updates["status"] = status
    return output.model_copy(update=updates)


def _delegation_prompt(
    target: str, task: CatalogTask | BuilderTask | ValueTask, locale: str
) -> str:
    return (
        f"Customer request for the {target} specialist.\n"
        f"Task: {task.goal}\n"
        f"Structured task: {task.model_dump_json()}\n"
        f"Reply language: {locale}"
    )


def _nested_timeout(ctx: RunContext[UXODeps]) -> float:
    """Total deadline passed to one nested specialist run.

    Always fits inside the remaining parent deadline with a reserve kept for the
    final response composition.
    """
    settings = get_settings()
    remaining = ctx.deps.budget.remaining()
    return max(
        1.0,
        min(
            remaining - settings.ai_specialist_reserve_seconds,
            settings.effective_specialist_timeout,
        ),
    )


def _recovered_builder(ctx: RunContext[UXODeps], error: ToolError) -> BuilderResult:
    """Return a validated payload preserved before a later failure."""
    stored: dict[str, Any] = ctx.deps.stored_results("builder")
    if not stored:
        return BuilderResult(invoked=True, status="failed", error=error)
    logger.warning(
        "uxo_result_recovered run_id=%s target=builder keys=%s",
        ctx.deps.run_id,
        ",".join(sorted(stored)),
    )
    return BuilderResult(
        invoked=True,
        status="partial",
        build_proposal=stored.get("build_proposal"),
        build_changeset=stored.get("build_changeset"),
        build_review=stored.get("build_review"),
        compatibility=stored.get("compatibility"),
        snapshot=stored.get("snapshot"),
        notes=["Результат сохранён до сбоя выполнения запроса."],
        error=error,
    )


def _recovered_catalog(ctx: RunContext[UXODeps], error: ToolError) -> CatalogResult:
    products = ctx.deps.stored_results("catalog").get("catalog_products") or []
    if not products:
        return CatalogResult(invoked=True, status="failed", error=error)
    logger.warning(
        "uxo_result_recovered run_id=%s target=catalog products=%d",
        ctx.deps.run_id,
        len(products),
    )
    return CatalogResult(
        invoked=True,
        status="partial",
        products=list(products)[:12],
        notes=["Результат сохранён до сбоя выполнения запроса."],
        error=error,
    )


def _recovered_value(ctx: RunContext[UXODeps], error: ToolError) -> ValueResult:
    stored: dict[str, Any] = ctx.deps.stored_results("value")
    if not stored:
        return ValueResult(invoked=True, status="failed", error=error)
    logger.warning(
        "uxo_result_recovered run_id=%s target=value keys=%s",
        ctx.deps.run_id,
        ",".join(sorted(stored)),
    )
    return ValueResult(
        invoked=True,
        status="partial",
        price_snapshot=stored.get("price_snapshot"),
        product_comparison=stored.get("value_comparison"),
        budget_assessment=stored.get("budget_assessment"),
        notes=["Результат сохранён до сбоя выполнения запроса."],
        error=error,
    )


def _diagnostics(
    ctx: RunContext[UXODeps],
    agent: str,
    stage: str,
    limits: AgentLimits,
    reserve_seconds: float,
) -> ModelCallDiagnostics:
    return ModelCallDiagnostics(
        run_id=ctx.deps.run_id,
        agent=agent,
        stage=stage,
        tool_calls=ctx.deps.budget.tool_calls_used,
        request_limit=limits.request_limit,
        tool_calls_limit=limits.tool_calls_limit,
        results_available=bool(
            ctx.deps.results and ctx.deps.results.has_results(agent)
        ),
        reserve_seconds=reserve_seconds,
        budget=ctx.deps.budget,
    )


def build_orchestrator(
    model: Model,
    catalog: Agent[UXODeps, CatalogResult],
    builder: Agent[UXODeps, BuilderResult],
    value: Agent[UXODeps, ValueResult],
) -> Agent[UXODeps, str]:
    settings = get_settings()
    orchestrator: Agent[UXODeps, str] = Agent(
        model,
        deps_type=UXODeps,
        output_type=str,
        instructions=[
            compose_instructions("orchestrator.md", include_store_profile=True),
            _dynamic_instructions,
        ],
        model_settings=default_model_settings(),
        tool_timeout=settings.effective_delegation_tool_timeout,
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
        limits = specialist_limits("catalog")
        token = set_model_call_context(
            _diagnostics(
                ctx,
                "catalog",
                "delegate_to_catalog",
                limits,
                settings.ai_specialist_reserve_seconds,
            )
        )
        try:
            result = await catalog.run(
                _delegation_prompt("Catalog", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=limits.usage_limits(),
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
                scope="specialist",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=catalog kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return _recovered_catalog(ctx, error)
        finally:
            reset_model_call_context(token)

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
        # The explicit customer maximum is propagated unchanged into the task the
        # specialist receives; the model cannot increase or drop it.
        normalized_budget = _normalized_task_budget(ctx, task)
        if normalized_budget is not None and normalized_budget != task.budget_rub:
            task = task.model_copy(update={"budget_rub": normalized_budget})
        limits = specialist_limits("builder")
        token = set_model_call_context(
            _diagnostics(
                ctx,
                "builder",
                "delegate_to_builder",
                limits,
                settings.ai_specialist_reserve_seconds,
            )
        )
        try:
            result = await builder.run(
                _delegation_prompt("Builder", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=limits.usage_limits(),
                timeout=_nested_timeout(ctx),
            )
            output = _sanitize_builder_result(ctx, result.output)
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
                scope="specialist",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=builder kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return _recovered_builder(ctx, error)
        finally:
            reset_model_call_context(token)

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
        limits = specialist_limits("value")
        token = set_model_call_context(
            _diagnostics(
                ctx,
                "value",
                "delegate_to_value",
                limits,
                settings.ai_specialist_reserve_seconds,
            )
        )
        try:
            result = await value.run(
                _delegation_prompt("Value", task, ctx.deps.locale),
                deps=ctx.deps,
                usage_limits=limits.usage_limits(),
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
                scope="specialist",
            )
            logger.warning(
                "uxo_delegate_failed run_id=%s target=value kind=%s elapsed=%.2f",
                ctx.deps.run_id,
                error.kind,
                ctx.deps.budget.elapsed(),
            )
            return _recovered_value(ctx, error)
        finally:
            reset_model_call_context(token)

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
