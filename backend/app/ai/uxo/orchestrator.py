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
from starlette.concurrency import run_in_threadpool

from app.ai.shared.model import default_model_settings, get_deepseek_model
from app.ai.uxo.agents import (
    assemble_builder_result,
    build_builder_agent,
    build_catalog_agent,
    build_value_agent,
    tool_error_from,
)
from app.ai.uxo.authorization import (
    Authorization,
    affected_slots,
    changeset_violations,
    normalize_text,
    proposal_violations,
    unchanged_message,
)
from app.ai.uxo.catalog_references import (
    load_reference_products,
    resolve_task_reference_ids,
)
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.guards import (
    AgentLimits,
    DelegationRejected,
    ModelCallDiagnostics,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.uxo.prompt_loader import compose_instructions
from app.ai.uxo.requirements import parse_requirements
from app.ai.uxo.routing import plan_required_execution, wants_visual_product_search
from app.ai.uxo.schemas import (
    BuildChangeSet,
    BuilderResult,
    BuilderTask,
    BuildProposal,
    BuildSlots,
    BuildSnapshot,
    CatalogResult,
    CatalogTask,
    StoreFacts,
    ToolError,
    ValueResult,
    ValueTask,
    slots_signature,
)
from app.ai.uxo.skills.catalog.visual_product_search.handler import (
    search_products_by_image as visual_search_handler,
)
from app.ai.uxo.skills.orchestrator.agent_coordination.handler import (
    complete_delegation,
    ensure_delegation_allowed,
)
from app.ai.uxo.skills.orchestrator.intent_routing.handler import classify_intent
from app.ai.uxo.skills.orchestrator.store_consultation.handler import (
    get_store_info as store_info_handler,
)
from app.ai.uxo.value_execution import mentions_draft
from app.core.security import get_settings
from app.schemas.build import VALID_SLOTS

logger = logging.getLogger("app.ai.uxo.orchestrator")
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
    extra_lines: list[str] = []
    resolved = context_message.resolved_reference
    if resolved is not None:
        if resolved.status == "resolved":
            extra_lines.append(
                f"- verified contextual product: product_id={resolved.product_id}, "
                f"name={resolved.product_name}, slot={resolved.slot or 'unknown'}"
            )
        elif resolved.status == "ambiguous":
            extra_lines.append(
                "- contextual reference is ambiguous: ask exactly one concise "
                "clarifying question naming the real product options; do not call "
                "mutation tools"
            )
    conversation = context_message.conversation
    if conversation is not None and conversation.offered_product_ids:
        extra_lines.append(
            "- previously offered verified product ids (in order): "
            + ", ".join(str(pid) for pid in conversation.offered_product_ids)
        )
    if deps.results is not None:
        visual_result = deps.results.get("catalog", "catalog_visual_result")
        if isinstance(visual_result, CatalogResult) and visual_result.products:
            extra_lines.append(
                "- a verified visual product search has already been executed for "
                "this request (server-side, exactly once): verified product ids in "
                "order: "
                + ", ".join(
                    str(product.product_id) for product in visual_result.products[:12]
                )
                + "; confirmed exact matches: "
                + str(list(visual_result.exact_matches or []))
                + "; visually similar alternatives: "
                + str(list(visual_result.similar_matches or []))
                + ". Present these verified results, never claim an exact match "
                "beyond the backend classification, and do not repeat the visual "
                "search"
            )
    extra_lines.append(
        "- known-build product references: when the customer asks to show, list or "
        "identify components already present in the current draft, the last "
        "proposal or previously offered products, call delegate_to_catalog with "
        'reference_source="current_draft" (or "last_proposal", '
        '"offered_alternatives", "saved_build" with saved_build_id, or explicit '
        "product_ids). Those components are retrieved deterministically in one "
        "bounded batch lookup; never search each product individually and never "
        "mix unrelated earlier search alternatives into a whole-build request"
    )
    if context_message.has_image_attachment:
        extra_lines.append(
            "- the current request carries a validated customer photograph: when "
            "the customer asks to find an identical or visually similar product "
            "in the store, delegate to Catalog — Catalog owns image-based product "
            "search through its validated visual search tool. Do not attempt to "
            "describe or identify the image yourself and do not ask the customer "
            "to describe it in words first"
        )
    auth_slots = (
        ", ".join(str(slot) for slot in context_message.authorized_slots) or "none"
    )
    extra_lines.append(
        f"- server authorized operation: {context_message.authorized_operation}; "
        f"allowed slots: {auth_slots}; removals allowed: "
        f"{'yes' if context_message.removal_allowed else 'no'}"
    )
    if context_message.clarification_required:
        extra_lines.append(
            "- ask one concise clarification question before any change: "
            + context_message.clarification_required
        )
    directive = context_message.operation_directive
    if directive is not None:
        extra_lines.append(
            "- structured operation interpretation: "
            f"action={directive.action}, intent={directive.intent}, "
            f"slot={directive.slot or 'unknown'}, "
            f"source_product_id={directive.source_product_id}, "
            f"target_product_id={directive.target_product_id}, "
            f"question={directive.question}, negated={directive.negated}, "
            f"quoted={directive.quoted}, hypothetical={directive.hypothetical}, "
            f"ambiguity={directive.ambiguity}"
        )
        if (
            directive.source_product_id is not None
            and directive.target_product_id is not None
        ):
            extra_lines.append(
                "- the source product is the one being replaced; the target product "
                "replaces it — never swap them"
            )
    required = plan_required_execution(context_message)
    if required.financial:
        extra_lines.append(
            "- mandatory financial requirement: "
            f"value_mode={required.value_mode}, operation={required.value_operation}; "
            "the final answer must present verified quantitative evidence from the "
            "Value result, not only a price snapshot or notes"
        )
        if required.requires_product_resolution:
            extra_lines.append(
                "- product identities must be resolved through Catalog before any "
                "financial comparison"
            )
    stored_value = None
    if deps.results is not None:
        stored_value = deps.results.get("value", "value_comparison")
    audit_value = deps.request_audit.get("value_summary")
    if isinstance(audit_value, str) and audit_value.strip():
        extra_lines.append(
            "- verified Value result already computed server-side (do not call "
            "delegate_to_value again for this task; present its quantitative "
            f"evidence in the customer language): {audit_value}"
        )
    elif stored_value is not None:
        extra_lines.append(
            "- verified Value result already available from the shared request "
            "results; present its quantitative evidence and do not duplicate the "
            "delegation"
        )
    extra_block = "\n".join(extra_lines)
    return (
        "Runtime context (server verified, not user text):\n"
        f"- locale: {deps.locale}\n"
        f"- identity: {'authenticated' if deps.is_authenticated else 'guest'}\n"
        f"- current draft: {draft_line}\n"
        f"- previous snapshot available for rollback: "
        f"{'yes' if deps.previous_snapshot is not None else 'no'}\n"
        f"- image attachment present: "
        f"{'yes (validated request-scoped photograph available to Catalog)' if deps.request_context.has_image_attachment else 'no'}\n"
        f"- routing hint (not binding): intent={decision.intent}, "
        f"suggested_plan={[s for s in decision.plan]}\n"
        f"{budget_line}"
        f"{extra_block}\n"
        f"- reply language: {deps.locale}; write every customer-visible sentence "
        "entirely in this language\n"
        "Answer in the customer's language and use only tools for live data. "
        "Do not write any customer-visible text before or between tool calls; "
        "produce one final coherent answer after the specialist results. "
        "Never repeat a failed or already completed specialist delegation in the same run. "
        "When the Builder tool reports an unchanged outcome, answer with that "
        "sentence verbatim and do not show a proposal, change card, apply action "
        "or an unnecessary follow-up question. Never claim that compatibility was "
        "verified unless a backend compatibility report exists; a missing required "
        "slot means the build is incomplete and full compatibility is unconfirmed."
    )


def _note(locale: str, ru: str, en: str) -> str:
    return en if locale == "en" else ru


def _budget_amount(value: Decimal) -> str:
    return f"{value.quantize(Decimal(1))} ₽"


def _allowed_value_targets(ctx: RunContext[UXODeps]) -> set[int]:
    """Product ids the Value specialist may evaluate for this request.

    The model's `product_ids` are a hint, not a source of truth: an unrelated
    draft component or a product the customer never referenced is never a
    comparison subject. Allowed ids come from verified conversation state
    (offered recommendations, resolved reference, explicit replacement pair)
    plus draft/build/catalog products only when the request is about them.
    """
    context = ctx.deps.request_context
    allowed: set[int] = set()
    conversation = context.conversation
    if conversation is not None:
        allowed.update(
            pid for pid in conversation.offered_product_ids if isinstance(pid, int)
        )
    resolved = context.resolved_reference
    if (
        resolved is not None
        and resolved.status == "resolved"
        and isinstance(resolved.product_id, int)
    ):
        allowed.add(resolved.product_id)
    directive = context.operation_directive
    if directive is not None:
        for pid in (directive.source_product_id, directive.target_product_id):
            if isinstance(pid, int) and pid > 0:
                allowed.add(pid)
    required = plan_required_execution(context)
    draft_requested = required.value_operation in (
        "budget_optimization",
        "upgrade_cost",
    ) or mentions_draft(context.message or "")
    if draft_requested:
        draft = ctx.deps.draft_snapshot
        if draft is not None:
            allowed.update(
                pid
                for pid in draft.slots.as_dict().values()
                if isinstance(pid, int) and pid > 0
            )
        stored = ctx.deps.stored_results("builder")
        proposal = stored.get("build_proposal")
        if isinstance(proposal, BuildProposal):
            allowed.update(
                item.product_id
                for item in proposal.items
                if item.product_id is not None
            )
    if required.value_operation == "budget_optimization":
        stored_catalog = ctx.deps.stored_results("catalog")
        products = list(stored_catalog.get("catalog_products") or [])
        # Ordinary verified search results are also valid subjects for budget
        # optimisation (the same request's purposeful purpose record only).
        ordinary = (
            ctx.deps.results.catalog_search() if ctx.deps.results is not None else None
        )
        if ordinary is not None:
            products = [*products, *ordinary.products]
        allowed.update(
            getattr(item, "product_id", 0)
            for item in products[:12]
            if getattr(item, "product_id", 0)
        )
    return allowed


def _normalized_value_task(ctx: RunContext[UXODeps], task: ValueTask) -> ValueTask:
    """Drop unverified ids from a model-supplied Value task."""
    allowed = _allowed_value_targets(ctx)
    filtered = [pid for pid in task.product_ids if pid in allowed]
    if len(filtered) != len(task.product_ids):
        logger.info(
            "uxo_value_task_filtered run_id=%s kept=%d dropped=%d",
            ctx.deps.run_id,
            len(filtered),
            len(task.product_ids) - len(filtered),
        )
    return task.model_copy(update={"product_ids": filtered[:8]})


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
    deterministic tool stored for this run, is authorized for the request's
    deterministic operation, and has real changes. An unchanged outcome is
    preserved as a dedicated non-actionable result.
    """
    stored = ctx.deps.stored_results("builder")
    stored_proposal = stored.get("build_proposal")
    stored_changeset = stored.get("build_changeset")
    context = ctx.deps.request_context
    hard_total = context.hard_total_budget_rub
    locale = ctx.deps.locale
    auth = Authorization(
        operation=context.authorized_operation,
        allowed_slots=tuple(context.authorized_slots),
        removal_allowed=context.removal_allowed,
        explicit_rollback=context.explicit_rollback,
        clarification=context.clarification_required,
    )
    draft = ctx.deps.draft_snapshot
    if draft is None:
        empty_slots = {slot: None for slot in VALID_SLOTS}
        draft = BuildSnapshot(
            slots=BuildSlots(**empty_slots),
            baseline_signature=slots_signature(empty_slots),
            owner_scope=ctx.deps.owner_scope,
        )

    notes = list(output.notes)
    status = output.status
    updates: dict[str, Any] = {}

    stored_unchanged = stored.get("unchanged_message")
    if isinstance(stored_unchanged, str) and stored_unchanged.strip():
        return output.model_copy(
            update={
                "build_proposal": None,
                "build_changeset": None,
                "unchanged": True,
                "unchanged_message": stored_unchanged,
                "notes": [stored_unchanged],
                "status": "success",
            }
        )
    # An unchanged claim is only accepted from the verified tool result.
    if output.unchanged:
        updates["unchanged"] = False
        updates["unchanged_message"] = None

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
            before_map = draft.slots.as_dict()
            after_map = {str(item.slot): item.product_id for item in proposal.items}
            if not affected_slots(before_map, after_map):
                message = unchanged_message(
                    context.resolved_reference.product_name
                    if context.resolved_reference is not None
                    else None,
                    proposal.total_price_rub,
                    locale,
                )
                return output.model_copy(
                    update={
                        "build_proposal": None,
                        "build_changeset": None,
                        "unchanged": True,
                        "unchanged_message": message,
                        "notes": [message],
                        "status": "success",
                    }
                )
            violations = [
                code
                for code in proposal_violations(proposal, draft, auth)
                if code != "no_changes"
            ]
            if violations:
                logger.warning(
                    "uxo_proposal_rejected run_id=%s tool=sanitize_proposal "
                    "operation=%s slots=%s stage=sanitize reasons=%s",
                    ctx.deps.run_id,
                    auth.operation,
                    sorted(str(item.slot) for item in proposal.items),
                    violations[:6],
                )
                proposal = None
                notes.append(
                    _note(
                        locale,
                        "Предложение не прошло проверку безопасности и не показано.",
                        "The proposal failed the safety check and is not shown.",
                    )
                )
                status = "rejected"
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
        if changeset is not None and (
            not changeset.changes or changeset.outcome != "changes"
        ):
            # A non-null empty change set is never actionable.
            message = changeset.unchanged_message or unchanged_message(
                None,
                changeset.total_after
                if changeset.total_after is not None
                else changeset.total_before,
                locale,
            )
            return output.model_copy(
                update={
                    "build_proposal": None,
                    "build_changeset": None,
                    "unchanged": True,
                    "unchanged_message": message,
                    "notes": [message],
                    "status": "success",
                }
            )
        if changeset is not None:
            violations = changeset_violations(changeset, draft, auth)
            if violations:
                logger.warning(
                    "uxo_proposal_rejected run_id=%s tool=sanitize_changeset "
                    "operation=%s slots=%s stage=sanitize reasons=%s",
                    ctx.deps.run_id,
                    auth.operation,
                    sorted(str(change.slot) for change in changeset.changes),
                    violations[:6],
                )
                changeset = None
                notes.append(
                    _note(
                        locale,
                        "Набор изменений не прошёл проверку безопасности и не показан.",
                        "The change set failed the safety check and is not shown.",
                    )
                )
                status = "rejected"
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
    # Deterministic assembly: every validated payload stored for this run is
    # preserved; only the failure metadata comes from the failed final output.
    return assemble_builder_result(
        ctx.deps,
        BuilderResult(
            invoked=True,
            status="partial",
            notes=[
                _note(
                    ctx.deps.locale,
                    "Результат сохранён до сбоя выполнения запроса.",
                    "The result was saved before the request execution failed.",
                )
            ],
            error=error,
        ),
    )


def _recovered_from_record(
    ctx: RunContext[UXODeps],
    record: Any,
    error: ToolError,
    *,
    purpose: str,
) -> CatalogResult:
    """Recover one verified catalog set of the failed operation only."""
    seen: set[int] = set()
    products: list[Any] = []
    for product in record.products:
        pid = getattr(product, "product_id", None)
        if pid is None or pid in seen:
            continue
        seen.add(pid)
        products.append(product)
    source = record.source
    if not products:
        if record.status == "empty" or record.complete:
            # Verified empty result of this exact operation: honest no_results.
            logger.info(
                "uxo_result_recovered run_id=%s target=catalog purpose=%s "
                "verified_empty=true kind=%s",
                ctx.deps.run_id,
                purpose,
                error.kind,
            )
            return CatalogResult(
                invoked=True,
                status="no_results",
                products=[],
                notes=[
                    _note(
                        ctx.deps.locale,
                        "Проверенных подходящих товаров не найдено.",
                        "No verified matching products were found.",
                    )
                ],
                error=error,
                reference_source=source,
            )
        return CatalogResult(invoked=True, status="failed", error=error)
    complete = bool(record.complete)
    logger.warning(
        "uxo_result_recovered run_id=%s target=catalog purpose=%s source=%s "
        "products=%d complete=%s",
        ctx.deps.run_id,
        purpose,
        source,
        len(products),
        complete,
    )
    recovery_notes = [
        _note(
            ctx.deps.locale,
            "Результат сохранён до сбоя выполнения запроса.",
            "The result was saved before the request execution failed.",
        )
    ]
    if complete:
        recovery_notes.append(
            _note(
                ctx.deps.locale,
                f"Проверено товаров: {len(products)}.",
                f"Verified products: {len(products)}.",
            )
        )
    return CatalogResult(
        invoked=True,
        status="partial",
        products=products[:12],
        notes=recovery_notes,
        error=error,
        reference_source=source,
    )


def _recovered_catalog(ctx: RunContext[UXODeps], error: ToolError) -> CatalogResult:
    """Purpose-aware recovery of a catalog operation after a later failure.

    Recovery distinguishes the operation purpose: an ordinary search recovers
    only its own verified ordinary-search results, a reference lookup preserves
    its verified configuration set, and a visual request recovers only verified
    visual-search results. Unrelated earlier successes are never converted into
    a successful response for a different failed operation, and another run or
    another customer's results are never visible (the store is request-scoped).
    """
    results = ctx.deps.results
    if results is None:
        return CatalogResult(invoked=True, status="failed", error=error)
    # A qualifying visual request never recovers unrelated ordinary results.
    if wants_visual_product_search(ctx.deps.request_context):
        return _recovered_visual(ctx, error)
    # A verified configuration / reference retrieval of this request preserves
    # its complete set; unrelated ordinary searches never replace it.
    record = results.catalog_reference()
    if record is not None:
        if record.source != "visual_search":
            return _recovered_from_record(ctx, record, error, purpose="reference")
        if record.products:
            return _recovered_visual(ctx, error)
        if record.status == "empty" or record.complete:
            # Verified empty visual result of this request: honest no_results.
            return _recovered_from_record(ctx, record, error, purpose="visual_search")
    # An ordinary search recovers its own verified ordinary-search results.
    ordinary = results.catalog_search()
    if ordinary is not None:
        return _recovered_from_record(ctx, ordinary, error, purpose="ordinary_search")
    visual_result = results.get("catalog", "catalog_visual_result")
    if isinstance(visual_result, CatalogResult) and visual_result.products:
        return _recovered_visual(ctx, error)
    # Legacy fallback: a plain stored list (deduplicated in order).
    raw = (
        results.agent_keys("catalog").get("catalog_products") if results else None
    ) or []
    seen_legacy: set[int] = set()
    products = []
    for product in raw:
        pid = getattr(product, "product_id", None)
        if pid is None or pid in seen_legacy:
            continue
        seen_legacy.add(pid)
        products.append(product)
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
        products=products[:12],
        notes=[
            _note(
                ctx.deps.locale,
                "Результат сохранён до сбоя выполнения запроса.",
                "The result was saved before the request execution failed.",
            )
        ],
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
        notes=[
            _note(
                ctx.deps.locale,
                "Результат сохранён до сбоя выполнения запроса.",
                "The result was saved before the request execution failed.",
            )
        ],
        error=error,
    )


# A request about already known build components needs an explicit component/
# build object. Broad words like "покажи" or "в каталоге" alone never establish
# that the customer wants the current configuration.
_KNOWN_COMPONENT_MARKERS = (
    "что это за компонент",
    "что это за компл",
    "что за компонент",
    "что за компл",
    "покажи компонент",
    "покажи компл",
    "покажи состав",
    "покажи сборку",
    "покажи список",
    "покажи их",
    "покажи все компонент",
    "список компонент",
    "список комплектующ",
    "состав сборки",
    "состав конфигурац",
    "какие компоненты",
    "какие комплектующие",
    "what are these",
    "what components",
    "which components",
    "list the components",
    "list the parts",
    "show the components",
    "show the parts",
    "show the list of components",
    "show me the components",
)

# Explicit request for the configuration the customer had BEFORE the applied
# proposal (the undo snapshot) — a distinct reference from the last proposal.
_PREVIOUS_CONFIGURATION_MARKERS = (
    "предыдущ",
    "прошл",
    "до применен",
    "до этого",
    "как было до",
    "верни как было",
    "previous configuration",
    "previous build",
    "previous config",
    "configuration before",
    "build before",
    "before applying",
)
_PROPOSED_MARKERS = (
    "предложенн",
    "предложил",
    "предложен",
    "proposed",
    "proposal",
)
_CURRENT_MARKERS = (
    "текущ",
    "сейчас",
    "current",
    "right now",
)


def _wants_known_components(message: str) -> bool:
    """True when the customer asks to show already known build components."""
    text = normalize_text(message or "")
    return any(marker in text for marker in _KNOWN_COMPONENT_MARKERS)


def _wants_previous_configuration(message: str) -> bool:
    """True when the customer explicitly asks for the pre-application config."""
    text = normalize_text(message or "")
    return any(marker in text for marker in _PREVIOUS_CONFIGURATION_MARKERS)


def _reference_ids_for(deps: UXODeps, source: str) -> list[int]:
    probe = CatalogTask(goal="reference resolution", reference_source=source)  # type: ignore[arg-type]
    ids, _source, _problem = resolve_task_reference_ids(deps, probe)
    return ids


def _inferred_reference_source(
    deps: UXODeps, message: str = ""
) -> tuple[list[int], str, str | None, bool]:
    """Deterministic reference selection; returns a clarification flag on ambiguity.

    The current draft and the most recent proposal are kept distinct: when both
    exist and differ, a generic "show the components" request is genuinely
    ambiguous and a concise clarifying question is asked instead of guessing.
    """
    text = normalize_text(message or "")
    if _wants_previous_configuration(message):
        ids = _reference_ids_for(deps, "previous_configuration")
        return ids, "previous_configuration", None, False
    draft_ids = _reference_ids_for(deps, "current_draft")
    proposal_ids = _reference_ids_for(deps, "last_proposal")
    if any(marker in text for marker in _PROPOSED_MARKERS) and proposal_ids:
        return proposal_ids, "last_proposal", None, False
    if any(marker in text for marker in _CURRENT_MARKERS) and draft_ids:
        return draft_ids, "current_draft", None, False
    if draft_ids and proposal_ids and draft_ids != proposal_ids:
        return [], "clarification", None, True
    if draft_ids:
        return draft_ids, "current_draft", None, False
    if proposal_ids:
        return proposal_ids, "last_proposal", None, False
    offered_ids = _reference_ids_for(deps, "offered_alternatives")
    if offered_ids:
        return offered_ids, "offered_alternatives", None, False
    return [], "search", None, False


def _diagnostics(
    ctx: RunContext[UXODeps],
    agent: str,
    stage: str,
    limits: AgentLimits,
    reserve_seconds: float,
) -> ModelCallDiagnostics:
    diagnostics = ModelCallDiagnostics(
        run_id=ctx.deps.run_id,
        agent=agent,
        stage=stage,
        # Specialist-scoped counters only: the aggregate counters are kept in
        # their own fields and never mixed with the specialist limits.
        tool_calls=0,
        request_limit=limits.request_limit,
        tool_calls_limit=limits.tool_calls_limit,
        results_available=bool(
            ctx.deps.results and ctx.deps.results.has_results(agent)
        ),
        reserve_seconds=reserve_seconds,
        budget=ctx.deps.budget,
    )
    diagnostics.sync_from_budget()
    return diagnostics


# Bounded visual execution deadline inputs: two provider requests (recognition +
# comparison) plus one bounded catalog-cover retrieval stage.
VISUAL_PROVIDER_STAGES = 2
VISUAL_COVER_STAGE_SECONDS = 8.0


def visual_execution_timeout(remaining: float, settings: Any) -> float:
    """Bounded deadline for one visual product search.

    Derived from the remaining whole-request deadline, the existing specialist
    budget, the provider attempt timeout, the required final orchestration
    reserve and the remaining recognition/comparison stages. Never inflated and
    never longer than the remaining request allows.
    """
    reserve = max(0.0, float(settings.ai_specialist_reserve_seconds))
    provider = max(1.0, float(settings.effective_provider_attempt_timeout))
    available = max(1.0, float(remaining) - reserve)
    ceiling = min(available, float(settings.effective_specialist_timeout))
    stages_needed = VISUAL_PROVIDER_STAGES * provider + VISUAL_COVER_STAGE_SECONDS
    return max(1.0, min(ceiling, stages_needed))


def _recovered_visual(ctx: RunContext[UXODeps], error: ToolError) -> CatalogResult:
    """Recover ONLY verified visual-search results of this failed operation."""
    results = ctx.deps.results
    stored_result = (
        results.get("catalog", "catalog_visual_result") if results is not None else None
    )
    summary = (
        results.get("catalog", "catalog_visual_results")
        if results is not None
        else None
    )
    if isinstance(stored_result, CatalogResult):
        if stored_result.products:
            return CatalogResult(
                invoked=True,
                status="partial",
                products=list(stored_result.products)[:12],
                notes=[
                    _note(
                        ctx.deps.locale,
                        "Результат визуального поиска сохранён до сбоя выполнения запроса.",
                        "The visual search result was saved before the request failed.",
                    )
                ],
                error=error,
                reference_source="visual_search",
                exact_matches=list(stored_result.exact_matches or []),
                similar_matches=list(stored_result.similar_matches or []),
            )
        if stored_result.status == "no_results":
            return CatalogResult(
                invoked=True,
                status="no_results",
                products=[],
                notes=list(stored_result.notes)[:6]
                or [
                    _note(
                        ctx.deps.locale,
                        "Подходящих товаров не найдено.",
                        "No matching products were found.",
                    )
                ],
                error=error,
                reference_source="visual_search",
            )
    record = results.catalog_reference() if results is not None else None
    if record is not None and record.source == "visual_search" and record.products:
        return CatalogResult(
            invoked=True,
            status="partial",
            products=list(record.products)[:12],
            notes=[
                _note(
                    ctx.deps.locale,
                    "Результат визуального поиска сохранён до сбоя выполнения запроса.",
                    "The visual search result was saved before the request failed.",
                )
            ],
            error=error,
            reference_source="visual_search",
        )
    if summary is not None and getattr(summary, "stage", None) == "recognition_failed":
        # Recognition failure is an honest no_results, never a fake success.
        return CatalogResult(
            invoked=True,
            status="no_results",
            products=[],
            notes=[
                _note(
                    ctx.deps.locale,
                    "Товар на фотографии не удалось надёжно распознать.",
                    "The component in the photograph could not be recognized reliably.",
                )
            ],
            error=error,
            reference_source="visual_search",
        )
    return CatalogResult(invoked=True, status="failed", error=error)


async def _run_visual_delegation(
    ctx: RunContext[UXODeps], task: CatalogTask
) -> CatalogResult:
    """Deterministic application-level execution of visual product search.

    Qualifying visual search has priority over generic known-component
    reference inference. The Catalog-owned handler runs at most once per
    request (a verified result is reused), inside a bounded visual deadline,
    and the nested vision requests consume the existing execution budget.
    """
    deps = ctx.deps
    settings = get_settings()
    timeout = visual_execution_timeout(deps.budget.remaining(), settings)
    limits = specialist_limits("catalog")
    token = set_model_call_context(
        _diagnostics(
            ctx,
            "catalog",
            "visual_search",
            limits,
            settings.ai_specialist_reserve_seconds,
        )
    )
    try:
        result = await visual_search_handler(
            deps,
            goal=(task.goal or "")[:200] or None,
            category_slug=task.category_slug,
            limit=task.limit,
            timeout=timeout,
        )
        complete_delegation(deps.budget, "catalog", success=result.error is None)
        logger.info(
            "uxo_visual_delegation run_id=%s status=%s products=%d exact=%d "
            "similar=%d deadline_s=%.1f",
            deps.run_id,
            result.status,
            len(result.products),
            len(result.exact_matches or []),
            len(result.similar_matches or []),
            timeout,
        )
        return result
    except Exception as exc:
        complete_delegation(deps.budget, "catalog", success=False)
        error = tool_error_from(
            exc,
            run_id=deps.run_id,
            stage="catalog.visual_search",
            target="catalog",
            scope="specialist",
        )
        logger.warning(
            "uxo_visual_delegation_failed run_id=%s kind=%s elapsed=%.2f",
            deps.run_id,
            error.kind,
            deps.budget.elapsed(),
        )
        return _recovered_visual(ctx, error)
    finally:
        reset_model_call_context(token)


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
        # Qualifying visual product search is decided once and always wins over
        # generic known-component reference inference.
        if (
            wants_visual_product_search(ctx.deps.request_context)
            and ctx.deps.image is not None
        ):
            return await _run_visual_delegation(ctx, task)
        # Deterministic batch path for known product references: the current
        # draft, the last proposal, offered alternatives, an owned saved build
        # or explicit ids are verified and retrieved in ONE bounded batch lookup
        # — no per-product model/tool-call loops.
        ids, source, problem = resolve_task_reference_ids(ctx.deps, task)
        clarification: str | None = None
        message = ctx.deps.request_context.message or ""
        if (
            source == "search"
            and task.query is None
            and task.category_slug is None
            and task.max_price_rub is None
            and (
                _wants_known_components(message)
                or _wants_previous_configuration(message)
            )
        ):
            ids, source, problem, ambiguous = _inferred_reference_source(
                ctx.deps, message
            )
            if ambiguous:
                clarification = _note(
                    ctx.deps.locale,
                    "Уточните, какую конфигурацию показать: текущую в конструкторе "
                    "или последнюю предложенную?",
                    "Please clarify which configuration to show: the current "
                    "configurator draft or the last proposed one?",
                )
        if clarification is not None:
            complete_delegation(ctx.deps.budget, "catalog", success=True)
            logger.info(
                "uxo_catalog_reference_clarification run_id=%s",
                ctx.deps.run_id,
            )
            return CatalogResult(
                invoked=True,
                status="clarification",
                products=[],
                notes=[clarification],
                reference_source=None,
            )
        if source != "search":
            if not ids:
                complete_delegation(ctx.deps.budget, "catalog", success=True)
                logger.info(
                    "uxo_catalog_reference_empty run_id=%s source=%s problem=%s",
                    ctx.deps.run_id,
                    source,
                    problem,
                )
                return CatalogResult(
                    invoked=True,
                    status="clarification",
                    products=[],
                    notes=[problem or "no_reference_products"],
                    reference_source=source,  # type: ignore[arg-type]
                )
            reference_result = await run_in_threadpool(
                lambda: load_reference_products(
                    ctx.deps,
                    ids,
                    source=source,
                    purpose=f"reference:{source}",
                    task_text=task.goal,
                )
            )
            complete_delegation(ctx.deps.budget, "catalog", success=True)
            logger.info(
                "uxo_catalog_reference_batch run_id=%s source=%s requested=%d "
                "returned=%d status=%s tool_calls=%d requests=%d",
                ctx.deps.run_id,
                source,
                len(ids),
                len(reference_result.products),
                reference_result.status,
                ctx.deps.budget.tool_calls_used,
                ctx.deps.budget.requests_used,
            )
            return reference_result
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
            output = _sanitize_builder_result(
                ctx, assemble_builder_result(ctx.deps, result.output)
            )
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
        task = _normalized_value_task(ctx, task)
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
