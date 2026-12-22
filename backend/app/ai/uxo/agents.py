"""Catalog, Builder and Value specialist agents and their model-visible tools.

Every tool is read-only or proposal-only, Pydantic-validated and registered on the
one agent allowed to use it. Database writes, SQL, shell, HTTP and admin actions are
never exposed.

Each DB-touching tool opens its own short-lived SQLAlchemy session through
`UXODeps.session_deps()`; no live Session is shared between concurrent tool calls
or kept alive after the HTTP endpoint that created the request context returns.
"""

from __future__ import annotations

import asyncio
import logging
from decimal import Decimal
from typing import Any, Literal, cast

from pydantic import ValidationError
from pydantic_ai import Agent, RunContext
from pydantic_ai.exceptions import (
    ModelAPIError,
    ModelAuthenticationError,
    ModelConnectionError,
    ModelEmptyResponseError,
    ModelHTTPError,
    ModelInvalidResponseError,
    ModelNotFoundError,
    ModelOverloadedError,
    ModelQuotaExceededError,
    ModelRateLimitError,
    ModelRequestTimeout,
    ModelSchemaTooComplexError,
    ModelServerError,
    ModelTimeoutError,
    ModelUnavailableError,
    RunCancelled,
    RunTimedOut,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.models import Model
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError, SQLAlchemyError

from app.ai.shared.concurrency import ActiveRunRejectedError, CapacityExceededError
from app.ai.shared.model import default_model_settings
from app.ai.uxo.authorization import (
    Authorization,
    affected_slots,
    changeset_violations,
    proposal_violations,
    unchanged_message,
)
from app.ai.uxo.catalog_references import load_reference_products
from app.ai.uxo.dependencies import ScopedDeps, UXODeps
from app.ai.uxo.guards import (
    AggregateBudgetExceededError,
    DelegationBudgetExceeded,
    DelegationRejected,
    DuplicateToolCallError,
    ModelBudgetExceededError,
    ModelRateLimitExceededError,
    RateLimitExceededError,
    RunDeadlineExceeded,
)
from app.ai.uxo.prompt_loader import compose_instructions
from app.ai.uxo.proposals import proposal_registry
from app.ai.uxo.requirements import parse_requirements
from app.ai.uxo.schemas import (
    AvailabilityResult,
    BudgetAssessment,
    BudgetAssessmentResult,
    BuildChangeSet,
    BuilderResult,
    BuildPriceComparison,
    BuildPriceComparisonResult,
    BuildProposal,
    BuildReview,
    BuildSlots,
    BuildSnapshot,
    CatalogFilterOptions,
    CatalogResult,
    CatalogSearchFilters,
    ChangesetToolResult,
    CompatibilityToolResult,
    ComponentRequirements,
    FilterCriteria,
    MoneyDelta,
    OwnedBuildList,
    OwnedBuildSummary,
    PriceEntry,
    PriceSnapshot,
    ProductComparison,
    ProductComparisonResult,
    ProductDetailsResult,
    ProductIdentityResult,
    ProductImages,
    ProductImagesResult,
    ProductReference,
    ProposalToolResult,
    RecommendationRequirements,
    SavedBuildResult,
    SlotProductId,
    SnapshotResult,
    ToolError,
    ValueCriteria,
    ValueResult,
    availability_of,
    slots_signature,
)
from app.ai.uxo.skills.builder.build_diff.handler import snapshot_with_slots
from app.ai.uxo.skills.builder.build_review.handler import review_build
from app.ai.uxo.skills.builder.build_rollback.handler import reverse_change_set
from app.ai.uxo.skills.builder.build_upgrade.handler import propose_upgrades
from app.ai.uxo.skills.builder.compatibility_analysis.handler import (
    check_build_selection,
)
from app.ai.uxo.skills.builder.pc_configuration.handler import (
    build_proposal_from_selection,
    construct_build,
    minimum_complete_total,
    repair_incompatible_proposal,
)
from app.ai.uxo.skills.catalog.product_filtering.handler import filter_candidates
from app.ai.uxo.skills.catalog.product_identification.handler import (
    resolve_product_identity,
)
from app.ai.uxo.skills.catalog.product_recommendation.handler import rank_candidates
from app.ai.uxo.skills.catalog.product_search.handler import (
    SLOT_CATEGORY_SLUGS,
    fetch_references,
    search_catalog,
    to_product_reference,
)
from app.ai.uxo.skills.catalog.specification_analysis.handler import (
    extract_verified_specs,
)
from app.ai.uxo.skills.catalog.visual_product_search.handler import (
    search_products_by_image as visual_search_handler,
)
from app.ai.uxo.skills.value.budget_optimization.handler import optimize_within_budget
from app.ai.uxo.skills.value.price_comparison.handler import compare_verified_prices
from app.ai.uxo.skills.value.price_performance.handler import assess_value
from app.ai.uxo.skills.value.tradeoff_explanation.handler import summarize_tradeoffs
from app.ai.uxo.skills.value.upgrade_evaluation.handler import (
    evaluate_upgrade,
    money_delta,
)
from app.models import SavedBuildItem
from app.schemas.build import VALID_SLOTS, Slot
from app.services import build_service
from app.services import catalog as catalog_service
from app.services import compatibility as compatibility_service
from app.services.errors import ServiceError

logger = logging.getLogger("app.ai.uxo.agents")

_ERROR_MESSAGES: dict[str, str] = {
    "unauthorized": "Требуется авторизация",
    "authorization_error": "Требуется авторизация",
    "not_found": "Запись не найдена",
    "no_results": "Подходящие товары не найдены",
    "validation": "Некорректные параметры запроса",
    "schema_error": "Некорректный формат данных от сервиса ИИ",
    "unavailable": "Сервис ИИ временно недоступен",
    "budget_exceeded": "Превышен бюджет выполнения запроса",
    "request_limit_exceeded": (
        "Достигнут внутренний лимит числа обращений агента к модели"
    ),
    "tool_calls_limit_exceeded": (
        "Достигнут внутренний лимит числа вызовов инструментов агентом"
    ),
    "aggregate_budget_exceeded": ("Превышен общий бюджет выполнения запроса"),
    "timeout": "Превышено время ожидания операции",
    "run_timeout": "Превышено общее время выполнения запроса",
    "specialist_timeout": "Превышено время работы специалиста",
    "tool_timeout": "Превышено время выполнения инструмента",
    "provider_timeout": "Сервис ИИ не ответил вовремя",
    "rate_limited": "Слишком много запросов к сервису ИИ; повторите позже",
    "provider_rate_limited": "Сервис ИИ ограничил частоту запросов",
    "provider_quota_exceeded": "Исчерпана квота сервиса ИИ",
    "provider_unavailable": "Сервис ИИ временно недоступен",
    "provider_error": "Ошибка сервиса ИИ",
    "database_error": "Ошибка базы данных каталога",
    "duplicate_delegation": "Повторный вызов специалиста отклонён",
    "duplicate_tool_call": "Повторный вызов инструмента с теми же аргументами отклонён",
    "rejected": "Повторный вызов специалиста отклонён",
    "capacity_exceeded": "Сейчас помощник перегружен. Попробуйте ещё раз чуть позже.",
    "cancelled": "Операция отменена",
    "insufficient_info": "Недостаточно данных для выполнения запроса",
    "unknown": "Операция не выполнена",
}


def _limit_category(exc: BaseException) -> str:
    """Allowlisted limit category from UsageLimitExceeded text; generic otherwise.

    Never invents an exact category when the library text carries no evidence.
    """
    text = str(exc).lower()
    if "tool_calls_limit" in text or "tool_calls=" in text:
        return "tool_calls_limit_exceeded"
    if "request_limit" in text or "requests=" in text:
        return "request_limit_exceeded"
    return "budget_exceeded"


def _status_code(exc: BaseException) -> int | None:
    try:
        value = getattr(exc, "status_code", None)
    except Exception:
        value = None
    if isinstance(value, int):
        return value
    try:
        response = getattr(exc, "response", None)
        code = getattr(response, "status_code", None)
    except Exception:
        return None
    return code if isinstance(code, int) else None


def classify_exception(
    exc: BaseException, *, scope: Literal["run", "specialist", "tool"] | None = None
) -> tuple[str, str]:
    """Map an exception chain to a typed ToolError kind and safe message.

    The whole `__cause__`/`__context__` chain is inspected so wrappers do not hide
    the underlying timeout/provider/authorization failure. Raw exception text is
    never returned to the model or UI for provider/internal failures. `scope`
    describes where the failure happened and selects `run_timeout`,
    `specialist_timeout` or `tool_timeout` for otherwise identical timeouts.
    """
    chain: list[BaseException] = []
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__

    timeout_kind = (
        "run_timeout"
        if scope == "run"
        else "specialist_timeout"
        if scope == "specialist"
        else "tool_timeout"
        if scope == "tool"
        else "timeout"
    )
    kind = "unknown"
    cancelled_seen = False
    for error in chain:
        # More specific timeout classes first; `RunTimedOut` also inherits
        # cancellation in PydanticAI 2.83, so timeouts precede `RunCancelled`.
        if isinstance(error, (ModelTimeoutError, ModelRequestTimeout)):
            kind = "provider_timeout"
            break
        if isinstance(error, RunDeadlineExceeded):
            kind = "run_timeout"
            break
        if isinstance(error, (RunTimedOut, TimeoutError)):
            kind = timeout_kind
            break
        if isinstance(error, (RunCancelled, asyncio.CancelledError)):
            # Deferred: a timeout that caused the cancellation must win.
            cancelled_seen = True
            continue
        if isinstance(error, CapacityExceededError):
            kind = "capacity_exceeded"
            break
        if isinstance(error, ActiveRunRejectedError):
            kind = "duplicate_delegation"
            break
        if isinstance(error, UsageLimitExceeded):
            kind = _limit_category(error)
            break
        if isinstance(
            error,
            (
                ModelBudgetExceededError,
                AggregateBudgetExceededError,
            ),
        ):
            kind = "aggregate_budget_exceeded"
            break
        if isinstance(error, ModelQuotaExceededError):
            kind = "provider_quota_exceeded"
            break
        if isinstance(error, (ModelRateLimitError, ModelRateLimitExceededError)):
            kind = "provider_rate_limited"
            break
        if isinstance(error, RateLimitExceededError):
            kind = "rate_limited"
            break
        if isinstance(error, DelegationRejected):
            if error.code == "deadline_exceeded":
                kind = "run_timeout"
            elif error.code == "budget_exceeded":
                kind = "aggregate_budget_exceeded"
            else:
                kind = "duplicate_delegation"
            break
        if isinstance(error, DelegationBudgetExceeded):
            kind = "aggregate_budget_exceeded"
            break
        if isinstance(error, DuplicateToolCallError):
            kind = "duplicate_tool_call"
            break
        if isinstance(error, PermissionError):
            kind = "authorization_error"
            break
        if isinstance(error, LookupError):
            kind = "not_found"
            break
        if isinstance(error, DBAPIError):
            kind = "database_error"
            break
        if isinstance(error, SQLAlchemyError):
            kind = "database_error"
            break
        if isinstance(error, ServiceError):
            if error.status_code == 429:
                kind = "rate_limited"
            elif error.status_code in (401, 403):
                kind = "authorization_error"
            elif error.status_code == 404:
                kind = "not_found"
            elif error.status_code in (408, 504):
                kind = "timeout"
            elif error.status_code in (400, 409, 413, 422):
                kind = "validation"
            else:
                kind = "unavailable"
            return kind, error.message[:300]
        if isinstance(error, ModelHTTPError):
            status = error.status_code
            if status in (401, 403):
                kind = "authorization_error"
            elif status == 404:
                kind = "not_found"
            elif status in (408, 504):
                kind = "provider_timeout"
            elif status == 429:
                kind = "provider_rate_limited"
            elif status == 402:
                kind = "provider_quota_exceeded"
            elif status in (400, 422):
                kind = "provider_error"
            elif status in (502, 503):
                kind = "provider_unavailable"
            else:
                kind = "provider_error"
            break
        if isinstance(error, ModelAuthenticationError):
            kind = "authorization_error"
            break
        if isinstance(error, ModelNotFoundError):
            kind = "not_found"
            break
        if isinstance(
            error,
            (
                ModelInvalidResponseError,
                ModelEmptyResponseError,
                ModelSchemaTooComplexError,
            ),
        ):
            kind = "schema_error"
            break
        if isinstance(
            error,
            (
                ModelUnavailableError,
                ModelServerError,
                ModelConnectionError,
                ModelOverloadedError,
            ),
        ):
            kind = "provider_unavailable"
            break
        if isinstance(error, ModelAPIError):
            api_status = _status_code(error)
            if api_status == 429:
                kind = "provider_rate_limited"
            elif api_status in (401, 403):
                kind = "authorization_error"
            elif api_status == 402:
                kind = "provider_quota_exceeded"
            elif api_status in (408, 504):
                kind = "provider_timeout"
            else:
                kind = "provider_error"
            break
        if isinstance(error, (ValidationError, UnexpectedModelBehavior)):
            kind = "schema_error"
            break
        if isinstance(error, ValueError):
            kind = "validation"
            break
    if kind == "unknown" and cancelled_seen:
        kind = "cancelled"
    message = _ERROR_MESSAGES.get(kind, _ERROR_MESSAGES["unknown"])
    if kind == "validation" and isinstance(exc, ValueError) and str(exc).strip():
        message = str(exc).strip()[:300]
    return kind, message


def tool_error_from(
    exc: Exception,
    *,
    run_id: str = "",
    stage: str = "",
    target: str | None = None,
    scope: Literal["run", "specialist", "tool"] | None = None,
) -> ToolError:
    kind, message = classify_exception(exc, scope=scope)
    chain = [type(item).__name__ for item in _exception_chain(exc)]
    logger.warning(
        "uxo_tool_error run_id=%s stage=%s target=%s kind=%s error_class=%s status=%s chain=%s",
        run_id,
        stage,
        target or "-",
        kind,
        type(exc).__name__,
        _status_code(exc) or "-",
        ">".join(chain),
    )
    if kind == "schema_error":
        fields = _validation_error_fields(exc)
        if fields:
            logger.warning(
                "uxo_schema_error_fields run_id=%s stage=%s target=%s fields=%s",
                run_id,
                stage,
                target or "-",
                ",".join(f"{path}:{error_type}" for path, error_type in fields),
            )
    return ToolError(kind=kind, message=message)  # type: ignore[arg-type]


def _validation_error_fields(exc: BaseException) -> list[tuple[str, str]]:
    """Field paths + error types of a Pydantic validation failure.

    Only the location and the error kind are returned: input values, messages
    and prompts are never logged, so no user data or model text can leak into
    diagnostics.
    """
    for item in _exception_chain(exc):
        errors = getattr(item, "errors", None)
        if not callable(errors):
            continue
        try:
            collected = errors()
        except Exception as error:  # pragma: no cover - defensive
            logger.debug(
                "validation_errors_unavailable error_class=%s", type(error).__name__
            )
            continue
        return [
            (
                ".".join(str(part) for part in (entry.get("loc") or ()))[:120],
                str(entry.get("type", ""))[:60],
            )
            for entry in list(collected)[:8]
        ]
    return []


def assemble_builder_result(deps: UXODeps, output: BuilderResult) -> BuilderResult:
    """Deterministically attach validated server-side payloads to a Builder result.

    The model only owns execution metadata (`status`, `notes`, `error`). Every
    large structured payload (proposal, change set, review, compatibility
    report, snapshot) is taken from the validated tool results stored for this
    run, so the model never has to reproduce them and can neither invent a
    proposal nor lose a real one because its final structured answer failed.
    """
    stored: dict[str, object] = deps.stored_results("builder")
    unchanged_message = stored.get("unchanged_message")
    saved_raw = stored.get("saved_builds")
    saved_builds: list[Any] = list(saved_raw) if isinstance(saved_raw, list) else []
    updates: dict[str, object] = {
        "build_proposal": stored.get("build_proposal"),
        "build_changeset": stored.get("build_changeset"),
        "build_review": stored.get("build_review"),
        "compatibility": stored.get("compatibility"),
        "snapshot": stored.get("snapshot"),
        "saved_builds": saved_builds,
    }
    if isinstance(unchanged_message, str) and unchanged_message.strip():
        updates["unchanged"] = True
        updates["unchanged_message"] = unchanged_message
    # A payload the model invented without a validated tool result is dropped
    # and explained honestly; a validated stored payload always wins.
    notes = list(output.notes)
    if output.build_proposal is not None and updates["build_proposal"] is None:
        notes.append(
            _localized(
                deps.locale,
                "Предложение не подтверждено сервером и не показано.",
                "The proposal was not confirmed by the server and is not shown.",
            )
        )
    if output.build_changeset is not None and updates["build_changeset"] is None:
        notes.append(
            _localized(
                deps.locale,
                "Набор изменений не подтверждён сервером и не показан.",
                "The change set was not confirmed by the server and is not shown.",
            )
        )
    if notes[-6:] != list(output.notes)[-6:]:
        updates["notes"] = notes[-6:]
    return output.model_copy(update=updates)


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def _guard_tool_call(
    ctx: RunContext[UXODeps], tool_name: str, args: dict[str, object] | None = None
) -> None:
    """Charge the aggregate tool-call budget and reject identical repeats."""
    ctx.deps.budget.charge_tool_call()
    ctx.deps.tool_guard.check(tool_name, args)


def _empty_snapshot(deps: UXODeps) -> BuildSnapshot:
    slots: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    return BuildSnapshot(
        slots=BuildSlots(**slots),
        baseline_signature=slots_signature(slots),
        editing_build_id=None,
        owner_scope=deps.owner_scope,
        source="current_draft",
    )


# --- Catalog agent tools ----------------------------------------------------


def build_catalog_agent(model: Model) -> Agent[UXODeps, CatalogResult]:
    agent: Agent[UXODeps, CatalogResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=CatalogResult,
        instructions=compose_instructions("catalog.md"),
        model_settings=default_model_settings(),
        tool_timeout=20,
        retries=0,
    )

    @agent.tool
    def search_products(
        ctx: RunContext[UXODeps],
        query: str | None = None,
        category_slug: str | None = None,
        manufacturer_slug: str | None = None,
        min_price_rub: Decimal | None = None,
        max_price_rub: Decimal | None = None,
        in_stock_only: bool = False,
        limit: int = 6,
        sort: Literal["relevance", "price_asc", "price_desc", "newest"] = "relevance",
    ) -> CatalogResult:
        """Search the real PC Builder catalog and return active product cards."""
        try:
            _guard_tool_call(
                ctx,
                "catalog.search_products",
                {
                    "query": query,
                    "category_slug": category_slug,
                    "manufacturer_slug": manufacturer_slug,
                    "min_price_rub": min_price_rub,
                    "max_price_rub": max_price_rub,
                    "in_stock_only": in_stock_only,
                    "limit": limit,
                    "sort": sort,
                },
            )
            filters = CatalogSearchFilters(
                query=(query or None),
                category_slug=(category_slug or None),
                manufacturer_slug=(manufacturer_slug or None),
                min_price_rub=min_price_rub,
                max_price_rub=max_price_rub,
                in_stock_only=in_stock_only,
                limit=max(1, min(12, int(limit))),
                sort=sort,
            )
            with ctx.deps.session_deps() as scoped:
                page = search_catalog(filters, scoped)
            # Generic searches never overwrite the verified reference set of the
            # current task; they are stored under their own purpose record (also
            # when the verified result is empty, so recovery can tell a verified
            # empty search from an unrecoverable failure).
            if ctx.deps.results is not None:
                ctx.deps.results.put_catalog_search(
                    list(page.items), query=query or "", task=query or ""
                )
            return CatalogResult(
                products=page.items,
                notes=page.notes,
                status="success" if page.items else "no_results",
                reference_source="search",
            )
        except Exception as exc:
            return CatalogResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.search_products"
                )
            )

    @agent.tool
    def get_product_details(
        ctx: RunContext[UXODeps],
        product_id: int | None = None,
        slug: str | None = None,
    ) -> ProductDetailsResult:
        """Return one real product with its verified stored characteristics."""
        try:
            _guard_tool_call(
                ctx,
                "catalog.get_product_details",
                {"product_id": product_id, "slug": slug},
            )
            with ctx.deps.session_deps() as scoped:
                detail = None
                if product_id is not None:
                    detail = catalog_service.get_active_product_by_id(
                        scoped.db, product_id
                    )
                elif slug:
                    detail = catalog_service.get_product_by_slug(scoped.db, slug)
                else:
                    return ProductDetailsResult(
                        error=ToolError(
                            kind="validation",
                            message="Укажите product_id или slug",
                        )
                    )
                if detail is None:
                    return ProductDetailsResult(
                        error=ToolError(
                            kind="not_found",
                            message="Товар не найден в каталоге",
                        )
                    )
                return ProductDetailsResult(
                    product=to_product_reference(detail),
                    specs=extract_verified_specs(detail)[:30],
                )
        except Exception as exc:
            return ProductDetailsResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.product_details"
                )
            )

    @agent.tool
    def get_category_filters(
        ctx: RunContext[UXODeps], category_slug: str | None = None
    ) -> CatalogFilterOptions:
        """Return real catalog filter options (categories, types, colors, brands)."""
        try:
            _guard_tool_call(
                ctx, "catalog.get_category_filters", {"category_slug": category_slug}
            )
            with ctx.deps.session_deps() as scoped:
                options = catalog_service.get_filter_options(
                    scoped.db,
                    categories=[category_slug] if category_slug else None,
                )
            return CatalogFilterOptions(
                category_slug=category_slug,
                categories=[
                    {"slug": c.slug, "name": c.name} for c in options.categories
                ][:40],
                types=[{"slug": t.slug, "name": t.name} for t in options.types][:60],
                colors=list(options.colors)[:40],
                manufacturers=[
                    {"slug": m.slug, "name": m.name} for m in options.manufacturers
                ][:60],
            )
        except Exception as exc:
            return CatalogFilterOptions(
                category_slug=category_slug,
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.category_filters"
                ),
            )

    @agent.tool
    def identify_product(ctx: RunContext[UXODeps], query: str) -> ProductIdentityResult:
        """Resolve an exact product slug, id or unique name; never guesses."""
        try:
            _guard_tool_call(ctx, "catalog.identify_product", {"query": query})
            with ctx.deps.session_deps() as scoped:
                product = resolve_product_identity(query, scoped)
            if product is None:
                return ProductIdentityResult(found=False)
            return ProductIdentityResult(found=True, product=product)
        except Exception as exc:
            return ProductIdentityResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.identify_product"
                )
            )

    @agent.tool
    def get_product_images(
        ctx: RunContext[UXODeps], product_id: int
    ) -> ProductImagesResult:
        """Return the authoritative gallery URLs and cover image of one product."""
        try:
            _guard_tool_call(
                ctx, "catalog.get_product_images", {"product_id": product_id}
            )
            with ctx.deps.session_deps() as scoped:
                detail = catalog_service.get_active_product_by_id(scoped.db, product_id)
                if detail is None:
                    return ProductImagesResult(
                        error=ToolError(kind="not_found", message="Товар не найден")
                    )
                return ProductImagesResult(
                    images=ProductImages(
                        product_id=detail.id,
                        cover_image_url=detail.cover_image_url,
                        images=[image.url for image in detail.images][:10],
                    )
                )
        except Exception as exc:
            return ProductImagesResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.product_images"
                )
            )

    @agent.tool
    def get_products_by_ids(
        ctx: RunContext[UXODeps], product_ids: list[int]
    ) -> CatalogResult:
        """Batch-retrieve verified active products by known ids in one lookup.

        Preserves the requested order and deduplicates ids; missing or inactive
        products are reported honestly instead of being fabricated.
        """
        try:
            ordered = list(
                dict.fromkeys(
                    int(pid) for pid in product_ids if isinstance(pid, int) and pid > 0
                )
            )
            _guard_tool_call(
                ctx, "catalog.get_products_by_ids", {"product_ids": ordered[:12]}
            )
            if not ordered:
                return CatalogResult(
                    status="no_results",
                    products=[],
                    notes=["No product ids were provided"],
                    reference_source="explicit_ids",
                )
            if len(ordered) > 12:
                return CatalogResult(
                    products=[],
                    notes=["Too many product ids requested"],
                    error=ToolError(
                        kind="validation",
                        message="За один запрос можно получить не более 12 товаров",
                    ),
                )
            return load_reference_products(
                ctx.deps,
                ordered,
                source="explicit_ids",
                purpose="products_by_ids",
                task_text="batch retrieval by ids",
            )
        except Exception as exc:
            return CatalogResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.products_by_ids"
                )
            )

    @agent.tool
    async def search_products_by_image(
        ctx: RunContext[UXODeps],
        goal: str | None = None,
        category_slug: str | None = None,
        limit: int = 6,
    ) -> CatalogResult:
        """Find identical or visually similar store products from a customer photo.

        Use only when the current request carries a validated image attachment
        and the customer asks for an identical or similar product in the store.
        """
        try:
            _guard_tool_call(
                ctx,
                "catalog.search_products_by_image",
                {
                    "goal": (goal or "")[:200],
                    "category_slug": category_slug,
                    "limit": max(1, min(12, int(limit))),
                },
            )
            return await visual_search_handler(
                ctx.deps,
                goal=goal,
                category_slug=category_slug,
                limit=limit,
            )
        except Exception as exc:
            return CatalogResult(
                error=tool_error_from(
                    exc,
                    run_id=ctx.deps.run_id,
                    stage="catalog.search_products_by_image",
                )
            )

    @agent.tool
    def get_product_availability(
        ctx: RunContext[UXODeps], product_id: int
    ) -> AvailabilityResult:
        """Read active/stock state of one real catalog product."""
        try:
            _guard_tool_call(
                ctx,
                "catalog.get_product_availability",
                {"product_id": product_id},
            )
            with ctx.deps.session_deps() as scoped:
                detail = catalog_service.get_active_product_by_id(scoped.db, product_id)
                if detail is None:
                    return AvailabilityResult(
                        product_id=product_id,
                        error=ToolError(kind="not_found", message="Товар не найден"),
                    )
                return AvailabilityResult(
                    product_id=detail.id,
                    is_active=detail.is_active,
                    availability=availability_of(
                        is_active=detail.is_active,
                        stock_quantity=detail.stock_quantity,
                    ),
                    stock_quantity=detail.stock_quantity,
                )
        except Exception as exc:
            return AvailabilityResult(
                product_id=product_id,
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="catalog.product_availability"
                ),
            )

    return agent


# --- Builder agent tools ----------------------------------------------------


def _load_candidate_pools(
    scoped: ScopedDeps,
    slots: list[Slot],
    *,
    per_slot_limit: int = 8,
) -> dict[str, list[ProductReference]]:
    """Load candidate pools with one list query per category + one detail batch.

    Replaces repeated per-slot/per-category detail lookups: summaries are
    collected for every needed category slug first, then all product details are
    loaded in one `get_active_products_by_ids` call (with real stock/price).
    """
    category_slugs: list[str] = []
    for slot in slots:
        for slug in SLOT_CATEGORY_SLUGS.get(slot, (slot,)):
            if slug not in category_slugs:
                category_slugs.append(slug)
    # Bounded, category-aware discovery: cheapest-first truncation excluded
    # relevant (quieter / better-specified) products before ranking. Two bounded
    # orderings are merged per category (up to 48 unique ids), then hydrated in
    # one batch query.
    page_size = max(12, min(24, per_slot_limit * 3))
    max_ids_per_category = 48
    ids_by_category: dict[str, list[int]] = {}
    all_ids: list[int] = []
    for slug in category_slugs:
        collected: list[int] = []
        seen_local: set[int] = set()
        for sort in ("price_asc", "price_desc"):
            page = catalog_service.list_products(
                scoped.db,
                page=1,
                page_size=page_size,
                categories=[slug],
                sort=sort,
            )
            for item in page.items:
                if item.id in seen_local:
                    continue
                seen_local.add(item.id)
                collected.append(item.id)
                if len(collected) >= max_ids_per_category:
                    break
            if len(collected) >= max_ids_per_category:
                break
        ids_by_category[slug] = collected
        for pid in collected:
            if pid not in all_ids:
                all_ids.append(pid)
    if not all_ids:
        return {slot: [] for slot in slots}
    details = catalog_service.get_active_products_by_ids(scoped.db, all_ids)
    refs_by_id = {pid: to_product_reference(detail) for pid, detail in details.items()}
    pools: dict[str, list[ProductReference]] = {}
    for slot in slots:
        collected_refs: list[ProductReference] = []
        seen: set[int] = set()
        for slug in SLOT_CATEGORY_SLUGS.get(slot, (slot,)):
            for pid in ids_by_category.get(slug, []):
                if pid in seen or pid not in refs_by_id:
                    continue
                seen.add(pid)
                collected_refs.append(refs_by_id[pid])
        pools[slot] = collected_refs[: max(per_slot_limit, 24)]
    return pools


def _localized(locale: str, ru: str, en: str) -> str:
    return en if locale == "en" else ru


def _budget_text(value: Decimal) -> str:
    rounded = value.quantize(Decimal(1))
    return f"{f'{rounded:,}'.replace(',', ' ')} ₽"


def _infeasible_budget_note(
    locale: str, hard_max: Decimal, cheapest: Decimal | None
) -> str:
    """Honest, localized explanation when no complete build fits the maximum."""
    if locale == "en":
        text = (
            "No complete compatible configuration fits the explicit maximum budget "
            f"of {_budget_text(hard_max)}."
        )
        if cheapest is not None:
            text += (
                " The cheapest complete configuration from available catalog items "
                f"costs {_budget_text(cheapest)}."
            )
        return text + " Ask the customer whether they agree to increase the budget."
    text = (
        "Не удалось собрать полную совместимую конфигурацию в пределах заданного "
        f"максимума {_budget_text(hard_max)}."
    )
    if cheapest is not None:
        text += (
            " Минимальная полная конфигурация из доступных товаров каталога стоит "
            f"{_budget_text(cheapest)}."
        )
    return text + " Уточните у клиента, готов ли он увеличить бюджет."


def _request_authorization(ctx: RunContext[UXODeps]) -> Authorization:
    context = ctx.deps.request_context
    return Authorization(
        operation=context.authorized_operation,
        allowed_slots=tuple(context.authorized_slots),
        removal_allowed=context.removal_allowed,
        explicit_rollback=context.explicit_rollback,
        clarification=context.clarification_required,
    )


def _clarification_note(locale: str) -> str:
    if locale == "en":
        return "Please clarify which exact product option you mean before I change the build."
    return (
        "Уточните, пожалуйста, какой именно вариант товара имеется в виду, "
        "прежде чем менять сборку."
    )


def _authorization_guard(ctx: RunContext[UXODeps], auth: Authorization) -> str | None:
    """Deterministic refusal note when no mutation is authorized for this request."""
    if auth.clarification:
        return auth.clarification
    snapshot = ctx.deps.draft_snapshot
    if snapshot is not None and snapshot.invalid_slots:
        return _localized(
            ctx.deps.locale,
            "В черновике есть товары, которые не удалось подтвердить в каталоге, "
            "поэтому изменять сборку нельзя.",
            "The draft contains products that could not be verified in the catalog, "
            "so the build cannot be changed.",
        )
    if not auth.mutations_allowed:
        return _localized(
            ctx.deps.locale,
            "Проверка и обзор не изменяют сборку. Укажите, какой компонент нужно "
            "установить, заменить или удалить.",
            "Reviewing does not change the build. Tell me which component to install, "
            "replace or remove.",
        )
    return None


def _rejected_note(locale: str, violations: list[str]) -> str:
    codes = ", ".join(sorted({code.split(":")[0] for code in violations})[:4])
    if locale == "en":
        return (
            "The change was rejected by the server authorization check "
            f"({codes}); the build was not changed."
        )
    return (
        f"Изменение отклонено серверной проверкой прав ({codes}); сборка не изменена."
    )


def _register_actionable_proposal(
    ctx: RunContext[UXODeps],
    baseline: BuildSnapshot,
    auth: Authorization,
    target_slots: dict[str, int | None],
    *,
    total_price_rub: Decimal | None,
    budget_max_rub: Decimal | None,
) -> str:
    """Register an actionable proposal in the server-authoritative registry."""
    previous = ctx.deps.previous_snapshot
    expected_post = ctx.deps.previous_post_snapshot
    record = proposal_registry.register(
        owner_key=ctx.deps.owner_scope,
        thread_id=ctx.deps.thread_id,
        draft_id=baseline.draft_id,
        editing_build_id=baseline.editing_build_id,
        initial_revision=baseline.draft_revision,
        baseline_slots=baseline.slots.as_dict(),
        operation=auth.operation,
        allowed_slots=auth.allowed_slots,
        removal_allowed=auth.removal_allowed,
        target_slots=target_slots,
        total_price_rub=total_price_rub,
        budget_max_rub=budget_max_rub,
        previous_slots=(previous.slots.as_dict() if previous is not None else None),
        expected_post_slots=(
            expected_post.slots.as_dict() if expected_post is not None else None
        ),
    )
    return record.proposal_id


def _finalize_proposal(
    proposal: BuildProposal,
    baseline: BuildSnapshot,
    auth: Authorization,
    locale: str,
) -> BuildProposal:
    """Recompute proposal metadata against the real draft and bind authorization."""
    selections: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    products: dict[int, ProductReference] = {}
    for item in proposal.items:
        selections[str(item.slot)] = item.product_id
        if item.product_id is not None and item.product is not None:
            products[item.product_id] = item.product
    finalized = build_proposal_from_selection(
        selections,
        products,
        baseline=baseline,
        proposal_id=proposal.proposal_id,
        title=proposal.title,
        reason=proposal.reason,
        budget_max_rub=proposal.budget_max_rub,
    )
    return finalized.model_copy(
        update={
            "compatibility": proposal.compatibility,
            "total_price_rub": proposal.total_price_rub,
            "operation": auth.operation,
            "allowed_slots": list(auth.allowed_slots),
            "removal_allowed": auth.removal_allowed,
            "draft_id": baseline.draft_id,
            "draft_revision": baseline.draft_revision,
        }
    )


def _unchanged_from_baseline(
    ctx: RunContext[UXODeps],
    baseline: BuildSnapshot,
    products: dict[int, ProductReference],
    preferred_name: str | None = None,
) -> str:
    """Localized unchanged sentence with the authoritative current total."""
    ids = [pid for pid in baseline.slots.as_dict().values() if pid is not None]
    total = (
        sum((products[pid].price_rub for pid in ids if pid in products), Decimal(0))
        if ids
        else Decimal(0)
    )
    total_value = total if any(pid in products for pid in ids) else None
    name = preferred_name
    if name is None and len(ids) == 1 and ids[0] in products:
        name = products[ids[0]].name
    return unchanged_message(name, total_value, ctx.deps.locale)


def _effective_target_budget(
    ctx: RunContext[UXODeps], requirements: ComponentRequirements
) -> tuple[Decimal | None, Decimal | None]:
    """Return (construction target budget, authoritative customer maximum).

    An explicit customer maximum is authoritative and is passed through
    unchanged; the model can neither increase nor discard it. When the customer
    only expressed an approximate preference the model/purpose amount stays a
    soft construction target and is not enforced as a hard maximum.
    """
    slot_scope = requirements.slot is not None
    context = ctx.deps.request_context
    hard = context.hard_budget_rub if slot_scope else context.hard_total_budget_rub
    parsed_purpose = parse_requirements(requirements.purpose).max_budget_rub
    soft = [
        amount
        for amount in (requirements.budget_rub, parsed_purpose)
        if amount is not None and amount > 0
    ]
    if hard is not None:
        return hard, hard
    if soft:
        return min(soft), None
    return None, None


def build_builder_agent(model: Model) -> Agent[UXODeps, BuilderResult]:
    agent: Agent[UXODeps, BuilderResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=BuilderResult,
        instructions=compose_instructions("builder.md"),
        model_settings=default_model_settings(),
        tool_timeout=25,
        # One bounded correction attempt for a malformed final structured
        # output (a second failure ends the run; there is no retry loop).
        retries=1,
    )

    @agent.output_validator
    def finalize_builder_result(
        ctx: RunContext[UXODeps], output: BuilderResult
    ) -> BuilderResult:
        """Attach validated server-side payloads; the model only sends metadata."""
        return assemble_builder_result(ctx.deps, output)

    @agent.tool
    def get_current_configuration(ctx: RunContext[UXODeps]) -> SnapshotResult:
        """Return the validated current draft snapshot supplied with this request."""
        try:
            _guard_tool_call(ctx, "builder.get_current_configuration", {})
            snapshot = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            ctx.deps.store_result("builder", "snapshot", snapshot)
            return SnapshotResult(snapshot=snapshot)
        except Exception as exc:
            return SnapshotResult(
                error=tool_error_from(
                    exc,
                    run_id=ctx.deps.run_id,
                    stage="builder.get_current_configuration",
                )
            )

    @agent.tool
    def list_saved_builds(ctx: RunContext[UXODeps]) -> OwnedBuildList:
        """List saved builds of the authenticated customer only."""
        if ctx.deps.user is None:
            return OwnedBuildList(
                error=ToolError(kind="unauthorized", message="Требуется авторизация")
            )
        try:
            _guard_tool_call(ctx, "builder.list_saved_builds", {})
            with ctx.deps.session_deps() as scoped:
                assert scoped.user is not None
                builds = build_service.list_builds(scoped.db, scoped.user.id)
                return OwnedBuildList(
                    builds=[
                        OwnedBuildSummary(
                            build_id=build.id,
                            name=build.name,
                            description=build.description,
                            version=build.version,
                            item_count=len(build.items),
                            updated_at=build.updated_at.isoformat()
                            if build.updated_at
                            else None,
                        )
                        for build in builds[:5]
                    ]
                )
        except Exception as exc:
            return OwnedBuildList(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.list_saved_builds"
                )
            )

    @agent.tool
    def get_saved_build(ctx: RunContext[UXODeps], build_id: int) -> SavedBuildResult:
        """Read one owner-scoped saved build; foreign ids reveal nothing."""
        if ctx.deps.user is None:
            return SavedBuildResult(
                error=ToolError(kind="unauthorized", message="Требуется авторизация")
            )
        try:
            _guard_tool_call(ctx, "builder.get_saved_build", {"build_id": build_id})
            with ctx.deps.session_deps() as scoped:
                assert scoped.user is not None
                build = build_service.get_build(scoped.db, build_id, scoped.user.id)
                if build is None:
                    return SavedBuildResult(
                        error=ToolError(kind="not_found", message="Сборка не найдена")
                    )
                rows = scoped.db.scalars(
                    select(SavedBuildItem)
                    .where(SavedBuildItem.build_id == build.id)
                    .order_by(SavedBuildItem.slot)
                ).all()
                slots: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
                for row in rows:
                    if row.slot in slots:
                        slots[row.slot] = row.product_id
                return SavedBuildResult(
                    snapshot=BuildSnapshot(
                        slots=BuildSlots(**slots),
                        baseline_signature=slots_signature(slots),
                        editing_build_id=build.id,
                        owner_scope=f"user:{scoped.user.id}",
                        source="saved_build",
                    )
                )
        except Exception as exc:
            return SavedBuildResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.get_saved_build"
                )
            )

    @agent.tool
    def check_compatibility(
        ctx: RunContext[UXODeps], slots: list[SlotProductId]
    ) -> CompatibilityToolResult:
        """Run the authoritative backend compatibility checker for given slots."""
        try:
            _guard_tool_call(
                ctx,
                "builder.check_compatibility",
                {"slots": [entry.model_dump() for entry in slots]},
            )
            selection: dict[str, int] = {}
            for entry in slots[:8]:
                if entry.slot in selection:
                    raise ValueError(f"Duplicate slot: {entry.slot}")
                selection[entry.slot] = entry.product_id
            draft = ctx.deps.draft_snapshot
            if draft is not None and draft.invalid_slots:
                return CompatibilityToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "В черновике есть неподтверждённые товары — совместимость не проверена.",
                            "The draft contains unverified products — compatibility was not checked.",
                        ),
                    )
                )
            # Always evaluate the merged candidate: the complete current draft
            # with only the supplied slots replaced. An isolated component (for
            # example one SSD) is never treated as the whole computer.
            merged: dict[str, int] = {
                str(slot): int(pid)
                for slot, pid in (draft.slots.as_dict().items() if draft else [])
                if isinstance(pid, int) and pid > 0
            }
            merged.update(selection)
            with ctx.deps.session_deps() as scoped:
                report = check_build_selection(merged, scoped)
            ctx.deps.store_result("builder", "compatibility", report)
            return CompatibilityToolResult(report=report)
        except Exception as exc:
            return CompatibilityToolResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.check_compatibility"
                )
            )

    @agent.tool
    def get_component_candidates(
        ctx: RunContext[UXODeps], requirements: ComponentRequirements
    ) -> CatalogResult:
        """Find real candidate components via Catalog search (never invented)."""
        try:
            _guard_tool_call(
                ctx,
                "builder.get_component_candidates",
                requirements.model_dump(mode="json"),
            )
            budget = requirements.budget_rub
            with ctx.deps.session_deps() as scoped:
                if requirements.slot:
                    pools = _load_candidate_pools(
                        scoped,
                        [requirements.slot],
                        per_slot_limit=max(6, requirements.limit),
                    )
                    products = filter_candidates(
                        pools.get(requirements.slot, []),
                        FilterCriteria(
                            max_price_rub=budget,
                            in_stock_only=requirements.in_stock_only,
                        ),
                    )
                    ranked = rank_candidates(
                        products,
                        RecommendationRequirements(
                            budget_rub=budget,
                            category_slug=requirements.category_slug,
                            in_stock_only=requirements.in_stock_only,
                        ),
                    )
                    found = [item.product for item in ranked.items][
                        : requirements.limit
                    ]
                    if found:
                        ctx.deps.store_result("builder", "catalog_products", found)
                    return CatalogResult(
                        products=found,
                        notes=[] if found else ["Кандидаты не найдены в каталоге"],
                        status="success" if found else "no_results",
                    )
                page = search_catalog(
                    CatalogSearchFilters(
                        category_slug=requirements.category_slug,
                        max_price_rub=budget,
                        in_stock_only=requirements.in_stock_only,
                        limit=requirements.limit,
                        sort="relevance",
                    ),
                    scoped,
                )
                if page.items:
                    ctx.deps.store_result(
                        "builder", "catalog_products", list(page.items)
                    )
                return CatalogResult(
                    products=page.items,
                    notes=page.notes
                    or ([] if page.items else ["Кандидаты не найдены в каталоге"]),
                    status="success" if page.items else "no_results",
                )
        except Exception as exc:
            return CatalogResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.component_candidates"
                )
            )

    @agent.tool
    def create_build_proposal(
        ctx: RunContext[UXODeps],
        requirements: ComponentRequirements,
        product_ids: list[SlotProductId] | None = None,
    ) -> ProposalToolResult:
        """Create a typed eight-slot proposal from validated real product ids.

        When `product_ids` is omitted the tool deterministically selects real
        catalog candidates for missing slots under the total budget (preserving
        existing draft selections), so a new-build request can call this tool
        directly. An explicit customer maximum budget is enforced on every path,
        totals are always recalculated from authoritative catalog prices, and a
        complete feasible configuration is searched for before giving up.
        """
        try:
            _guard_tool_call(
                ctx,
                "builder.create_build_proposal",
                {
                    "requirements": requirements.model_dump(mode="json"),
                    "product_ids": [
                        entry.model_dump() for entry in (product_ids or [])
                    ],
                },
            )
            auth = _request_authorization(ctx)
            guard_note = _authorization_guard(ctx, auth)
            if guard_note is not None:
                return ProposalToolResult(notes=[guard_note])
            if auth.operation == "modify_slots":
                allowed_slots = list(auth.allowed_slots)
                if len(allowed_slots) != 1:
                    return ProposalToolResult(
                        notes=[_clarification_note(ctx.deps.locale)]
                    )
                scoped_slot = allowed_slots[0]
                if product_ids and any(
                    entry.slot != scoped_slot for entry in product_ids[:8]
                ):
                    return ProposalToolResult(
                        error=ToolError(
                            kind="validation",
                            message=_rejected_note(
                                ctx.deps.locale, ["unexpected_slot"]
                            ),
                        )
                    )
                requirements = requirements.model_copy(update={"slot": scoped_slot})
            baseline = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            selections: dict[str, int | None] = dict(baseline.slots.as_dict())
            slot_scope = requirements.slot is not None
            target_budget, hard_max = _effective_target_budget(ctx, requirements)
            locale = ctx.deps.locale
            effective_requirements = requirements.model_copy(
                update={"budget_rub": target_budget}
            )
            with ctx.deps.session_deps() as scoped:
                existing_ids = [
                    pid for pid in baseline.slots.as_dict().values() if pid is not None
                ]
                baseline_products = fetch_references(
                    scoped.db, existing_ids, include_inactive=True
                )
                # A slot-scoped modification may replace an already occupied slot:
                # construction sees that one slot as empty while every other
                # baseline selection stays untouched. Metadata is recomputed
                # against the real draft afterwards.
                construction_baseline = baseline
                if slot_scope:
                    scoped_slot_name = str(requirements.slot)
                    if baseline.slots.as_dict().get(scoped_slot_name) is not None:
                        cleared_slots = dict(baseline.slots.as_dict())
                        cleared_slots[scoped_slot_name] = None
                        construction_baseline = baseline.model_copy(
                            update={"slots": BuildSlots(**cleared_slots)}
                        )
                loaded_pools: dict[str, list[ProductReference]] | None = None

                def candidate_pools() -> dict[str, list[ProductReference]]:
                    nonlocal loaded_pools
                    if loaded_pools is None:
                        slots: list[Slot] = (
                            [cast(Slot, str(requirements.slot))]
                            if slot_scope
                            else [
                                cast(Slot, slot)
                                for slot in VALID_SLOTS
                                if baseline.slots.as_dict().get(slot) is None
                            ]
                        )
                        loaded_pools = _load_candidate_pools(
                            scoped,
                            slots,
                            per_slot_limit=max(6, min(10, requirements.limit * 2)),
                        )
                    return loaded_pools

                proposal: BuildProposal | None = None
                if product_ids:
                    seen: set[str] = set()
                    provided_ids: list[int] = []
                    for entry in product_ids[:8]:
                        if entry.slot in seen:
                            raise ValueError(f"Duplicate slot: {entry.slot}")
                        seen.add(entry.slot)
                        provided_ids.append(entry.product_id)
                    provided_refs = fetch_references(scoped.db, provided_ids)
                    for entry in product_ids[:8]:
                        ref = provided_refs.get(entry.product_id)
                        if ref is None:
                            raise ValueError(
                                f"Product {entry.product_id} is not available"
                            )
                        slot_check = compatibility_service.check_slot_compatibility(
                            scoped.db, entry.product_id, entry.slot
                        )
                        if slot_check.status != "compatible":
                            raise ValueError(f"{entry.slot}: {slot_check.message}")
                        selections[entry.slot] = entry.product_id
                    selected_ids = [
                        pid for pid in selections.values() if pid is not None
                    ]
                    products = fetch_references(
                        scoped.db, selected_ids, include_inactive=True
                    )
                    explicit = build_proposal_from_selection(
                        selections,
                        products,
                        baseline=baseline,
                        proposal_id=f"proposal-{slots_signature(selections)}",
                        title=(
                            "Предложенная конфигурация"
                            if locale != "en"
                            else "Proposed configuration"
                        ),
                        reason=requirements.purpose
                        or (
                            "Предложение на основе каталога."
                            if locale != "en"
                            else "Proposal based on the catalog."
                        ),
                        budget_max_rub=hard_max,
                    )
                    over_budget = False
                    if hard_max is not None:
                        if slot_scope:
                            slot_item = next(
                                (
                                    item
                                    for item in explicit.items
                                    if str(item.slot) == str(requirements.slot)
                                ),
                                None,
                            )
                            over_budget = (
                                slot_item is None
                                or slot_item.product is None
                                or slot_item.product.price_rub > hard_max
                            )
                        else:
                            over_budget = (
                                bool(explicit.missing_slots)
                                or explicit.total_price_rub > hard_max
                            )
                    if not over_budget:
                        proposal = explicit
                    else:
                        # Explicit ids exceed the customer maximum: run the same
                        # bounded deterministic search over real catalog pools,
                        # preserving the customer's existing draft selections.
                        replacement = construct_build(
                            effective_requirements,
                            candidate_pools(),
                            baseline=construction_baseline,
                            baseline_products=baseline_products,
                            locale=locale,
                        )
                        replacement_ok = (
                            replacement.total_price_rub <= hard_max
                            and not replacement.missing_slots
                            if hard_max is not None and not slot_scope
                            else True
                        )
                        if slot_scope:
                            slot_item = next(
                                (
                                    item
                                    for item in replacement.items
                                    if str(item.slot) == str(requirements.slot)
                                ),
                                None,
                            )
                            replacement_ok = (
                                replacement_ok
                                and slot_item is not None
                                and slot_item.product is not None
                                and (
                                    hard_max is None
                                    or slot_item.product.price_rub <= hard_max
                                )
                            )
                        if replacement_ok and replacement.missing_slots == []:
                            proposal = replacement.model_copy(
                                update={"budget_max_rub": hard_max}
                            )
                        elif slot_scope and replacement_ok:
                            proposal = replacement.model_copy(
                                update={"budget_max_rub": None}
                            )
                        else:
                            cheapest = (
                                minimum_complete_total(
                                    effective_requirements,
                                    candidate_pools(),
                                    baseline,
                                    baseline_products,
                                )
                                if hard_max is not None and not slot_scope
                                else None
                            )
                            return ProposalToolResult(
                                notes=[
                                    _infeasible_budget_note(locale, hard_max, cheapest)
                                ]
                                if hard_max is not None
                                else [
                                    _localized(
                                        locale,
                                        "Не удалось подобрать комплектующие под требования.",
                                        "Could not find components matching the requirements.",
                                    )
                                ]
                            )
                else:
                    pools = candidate_pools()
                    proposal = construct_build(
                        effective_requirements,
                        pools,
                        baseline=construction_baseline,
                        baseline_products=baseline_products,
                        locale=locale,
                    )
                    proposal = proposal.model_copy(update={"budget_max_rub": hard_max})

                assert proposal is not None
                # Compatibility-aware selection: repair a conflicting combination
                # with bounded alternatives from the same pool (full builds).
                if not slot_scope:
                    prelim = {
                        str(item.slot): item.product_id
                        for item in proposal.items
                        if item.product_id is not None
                    }
                    if prelim:
                        prelim_report = check_build_selection(prelim, scoped)
                        proposal = proposal.model_copy(
                            update={"compatibility": prelim_report}
                        )
                        if prelim_report.overall_status == "incompatible":
                            proposal = repair_incompatible_proposal(
                                proposal,
                                candidate_pools(),
                                effective_requirements,
                                lambda trial: check_build_selection(trial, scoped),
                            )
                selection: dict[str, int] = {
                    str(item.slot): item.product_id
                    for item in proposal.items
                    if item.product_id is not None
                }
                if selection:
                    report = check_build_selection(selection, scoped)
                    proposal = proposal.model_copy(update={"compatibility": report})

                # Authoritative total: recalculated from verified catalog prices,
                # never from model text. Enforce the customer maximum again.
                authoritative_total = sum(
                    (
                        item.product.price_rub
                        for item in proposal.items
                        if item.product_id is not None and item.product is not None
                    ),
                    Decimal(0),
                )
                unreferenced = any(
                    item.product_id is not None and item.product is None
                    for item in proposal.items
                )
                proposal = proposal.model_copy(
                    update={"total_price_rub": authoritative_total}
                )
                if hard_max is not None:
                    if slot_scope:
                        slot_item = next(
                            (
                                item
                                for item in proposal.items
                                if str(item.slot) == str(requirements.slot)
                            ),
                            None,
                        )
                        if (
                            slot_item is None
                            or slot_item.product is None
                            or slot_item.product.price_rub > hard_max
                        ):
                            return ProposalToolResult(
                                notes=[_infeasible_budget_note(locale, hard_max, None)]
                            )
                        proposal = proposal.model_copy(update={"budget_max_rub": None})
                    else:
                        if (
                            proposal.missing_slots
                            or unreferenced
                            or authoritative_total > hard_max
                        ):
                            cheapest = minimum_complete_total(
                                effective_requirements,
                                candidate_pools(),
                                baseline,
                                baseline_products,
                            )
                            return ProposalToolResult(
                                notes=[
                                    _infeasible_budget_note(locale, hard_max, cheapest)
                                ]
                            )
                        proposal = proposal.model_copy(
                            update={"budget_max_rub": hard_max}
                        )
                proposal = _finalize_proposal(proposal, baseline, auth, locale)
                before_map = baseline.slots.as_dict()
                after_map = {str(item.slot): item.product_id for item in proposal.items}
                if not affected_slots(before_map, after_map):
                    preferred_name = (
                        ctx.deps.request_context.resolved_reference.product_name
                        if ctx.deps.request_context.resolved_reference is not None
                        else None
                    )
                    message = _unchanged_from_baseline(
                        ctx, baseline, baseline_products, preferred_name
                    )
                    ctx.deps.store_result("builder", "unchanged_message", message)
                    return ProposalToolResult(
                        unchanged=True,
                        unchanged_message=message,
                        notes=[message],
                    )
                violations = [
                    code
                    for code in proposal_violations(proposal, baseline, auth)
                    if code != "no_changes"
                ]
                if violations:
                    logger.warning(
                        "uxo_proposal_rejected run_id=%s tool=create_build_proposal "
                        "operation=%s slots=%s stage=tool reasons=%s",
                        ctx.deps.run_id,
                        auth.operation,
                        sorted(str(item.slot) for item in proposal.items),
                        violations[:6],
                    )
                    return ProposalToolResult(
                        error=ToolError(
                            kind="validation",
                            message=_rejected_note(ctx.deps.locale, violations),
                        )
                    )
            target_slots = baseline.slots.as_dict()
            for item in proposal.items:
                target_slots[str(item.slot)] = item.product_id
            registered_id = _register_actionable_proposal(
                ctx,
                baseline,
                auth,
                target_slots,
                total_price_rub=proposal.total_price_rub,
                budget_max_rub=proposal.budget_max_rub,
            )
            proposal = proposal.model_copy(update={"proposal_id": registered_id})
            ctx.deps.store_result("builder", "build_proposal", proposal)
            return ProposalToolResult(build_proposal=proposal)
        except Exception as exc:
            return ProposalToolResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.create_build_proposal"
                )
            )

    @agent.tool
    def create_build_changeset(
        ctx: RunContext[UXODeps],
        changes: list[SlotProductId],
        reason: str = "",
    ) -> ChangesetToolResult:
        """Create an explicit add/replace/remove change set against the current draft."""
        try:
            _guard_tool_call(
                ctx,
                "builder.create_build_changeset",
                {
                    "changes": [entry.model_dump() for entry in changes],
                    "reason": reason,
                },
            )
            if not changes:
                raise ValueError("Список изменений пуст")
            auth = _request_authorization(ctx)
            guard_note = _authorization_guard(ctx, auth)
            if guard_note is not None:
                return ChangesetToolResult(notes=[guard_note])
            unauthorized_slots = [
                str(entry.slot)
                for entry in changes[:8]
                if not auth.slot_allowed(str(entry.slot))
            ]
            if unauthorized_slots:
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_rejected_note(
                            ctx.deps.locale,
                            [f"unexpected_slot:{slot}" for slot in unauthorized_slots],
                        ),
                    )
                )
            baseline = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            with ctx.deps.session_deps() as scoped:
                baseline_ids = [
                    pid for pid in baseline.slots.as_dict().values() if pid is not None
                ]
                baseline_products = fetch_references(
                    scoped.db, baseline_ids, include_inactive=True
                )
                refs = fetch_references(
                    scoped.db, [entry.product_id for entry in changes[:8]]
                )
                candidates: dict[str, ProductReference | None] = {}
                for entry in changes[:8]:
                    ref = refs.get(entry.product_id)
                    if ref is None:
                        raise ValueError(f"Product {entry.product_id} is not available")
                    slot_check = compatibility_service.check_slot_compatibility(
                        scoped.db, entry.product_id, entry.slot
                    )
                    if slot_check.status != "compatible":
                        raise ValueError(f"{entry.slot}: {slot_check.message}")
                    candidates[entry.slot] = ref
                changeset = propose_upgrades(
                    baseline,
                    candidates,
                    proposal_id=f"changeset-{ctx.deps.run_id}",
                    title=_localized(
                        ctx.deps.locale,
                        "Предлагаемые изменения",
                        "Proposed changes",
                    ),
                    reason=reason[:300],
                    baseline_products=baseline_products,
                )
                if changeset.changes:
                    after_slots = baseline.slots.as_dict()
                    for entry in changes[:8]:
                        after_slots[entry.slot] = entry.product_id
                    selection = {
                        slot: pid
                        for slot, pid in after_slots.items()
                        if pid is not None
                    }
                    report = check_build_selection(selection, scoped)
                    changeset = changeset.model_copy(update={"compatibility": report})

                if not changeset.changes:
                    product_name = (
                        refs[changes[0].product_id].name
                        if len(changes) == 1 and changes[0].product_id in refs
                        else None
                    )
                    total_value = (
                        changeset.total_after
                        if changeset.total_after is not None
                        else changeset.total_before
                    )
                    message = unchanged_message(
                        product_name, total_value, ctx.deps.locale
                    )
                    ctx.deps.store_result("builder", "unchanged_message", message)
                    return ChangesetToolResult(
                        unchanged=True,
                        unchanged_message=message,
                        notes=[message],
                    )

                # Hard customer budget: a total maximum applies to the resulting
                # configuration; a single-component maximum applies to the named
                # component's new product. Neither may be bypassed by an upgrade.
                context = ctx.deps.request_context
                hard_total = context.hard_total_budget_rub
                if (
                    hard_total is not None
                    and changeset.total_after is not None
                    and changeset.total_after > hard_total
                ):
                    return ChangesetToolResult(
                        error=ToolError(
                            kind="budget_exceeded",
                            message=_infeasible_budget_note(
                                ctx.deps.locale, hard_total, changeset.total_after
                            ),
                        )
                    )
                hard_slot = context.hard_budget_rub
                customer_category = parse_requirements(context.message).category_slug
                if (
                    hard_slot is not None
                    and hard_slot != hard_total
                    and customer_category is not None
                ):
                    for change in changeset.changes:
                        if (
                            str(change.slot) != customer_category
                            and customer_category
                            not in SLOT_CATEGORY_SLUGS.get(
                                str(change.slot), (str(change.slot),)
                            )
                        ):
                            continue
                        if (
                            change.new_product is not None
                            and change.new_product.price_rub > hard_slot
                        ):
                            return ChangesetToolResult(
                                error=ToolError(
                                    kind="budget_exceeded",
                                    message=_infeasible_budget_note(
                                        ctx.deps.locale,
                                        hard_slot,
                                        change.new_product.price_rub,
                                    ),
                                )
                            )
                if hard_total is not None:
                    changeset = changeset.model_copy(
                        update={"budget_max_rub": hard_total}
                    )
                changeset = changeset.model_copy(
                    update={
                        "outcome": "changes",
                        "operation": auth.operation,
                        "allowed_slots": list(auth.allowed_slots),
                        "removal_allowed": auth.removal_allowed,
                        "draft_id": baseline.draft_id,
                        "draft_revision": baseline.draft_revision,
                    }
                )
                violations = changeset_violations(changeset, baseline, auth)
                if violations:
                    logger.warning(
                        "uxo_proposal_rejected run_id=%s tool=create_build_changeset "
                        "operation=%s slots=%s stage=tool reasons=%s",
                        ctx.deps.run_id,
                        auth.operation,
                        sorted(str(change.slot) for change in changeset.changes),
                        violations[:6],
                    )
                    return ChangesetToolResult(
                        error=ToolError(
                            kind="validation",
                            message=_rejected_note(ctx.deps.locale, violations),
                        )
                    )
                target_slots = baseline.slots.as_dict()
                for change in changeset.changes:
                    target_slots[str(change.slot)] = change.new_product_id
                registered_id = _register_actionable_proposal(
                    ctx,
                    baseline,
                    auth,
                    target_slots,
                    total_price_rub=changeset.total_after,
                    budget_max_rub=changeset.budget_max_rub,
                )
                changeset = changeset.model_copy(update={"proposal_id": registered_id})
            ctx.deps.store_result("builder", "build_changeset", changeset)
            return ChangesetToolResult(build_changeset=changeset)
        except Exception as exc:
            return ChangesetToolResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.create_build_changeset"
                )
            )

    @agent.tool
    def propose_rollback(
        ctx: RunContext[UXODeps], previous_snapshot_ref: str = "latest"
    ) -> ChangesetToolResult:
        """Create the exact inverse of the changes from the verified previous snapshot."""
        try:
            _guard_tool_call(
                ctx,
                "builder.propose_rollback",
                {"previous_snapshot_ref": previous_snapshot_ref},
            )
            auth = _request_authorization(ctx)
            if not auth.explicit_rollback or auth.operation != "rollback":
                logger.warning(
                    "uxo_proposal_rejected run_id=%s tool=propose_rollback "
                    "operation=%s stage=authorization reasons=unauthorized_rollback",
                    ctx.deps.run_id,
                    auth.operation,
                )
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "Возврат возможен только по явному запросу клиента.",
                            "A rollback is possible only on an explicit customer request.",
                        ),
                    )
                )
            stored_previous = ctx.deps.previous_snapshot
            if stored_previous is None:
                return ChangesetToolResult(
                    error=ToolError(
                        kind="not_found",
                        message=_localized(
                            ctx.deps.locale,
                            "Нет проверенного предыдущего снимка конфигурации",
                            "No verified previous configuration snapshot exists",
                        ),
                    )
                )
            if (
                stored_previous.owner_scope
                and stored_previous.owner_scope != ctx.deps.owner_scope
            ):
                return ChangesetToolResult(
                    error=ToolError(
                        kind="unauthorized",
                        message=_localized(
                            ctx.deps.locale,
                            "Снимок принадлежит другой сессии",
                            "The snapshot belongs to another session",
                        ),
                    )
                )
            current = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            previous_map = stored_previous.slots.as_dict()
            if not any(pid is not None for pid in previous_map.values()):
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "Пустой снимок нельзя использовать для возврата.",
                            "An empty snapshot cannot be used for a rollback.",
                        ),
                    )
                )
            if stored_previous.invalid_slots or current.invalid_slots:
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "Снимок содержит неподтверждённые товары — возврат невозможен.",
                            "The snapshot contains unverified products — rollback is not possible.",
                        ),
                    )
                )
            expected_post = ctx.deps.previous_post_snapshot
            if (
                expected_post is None
                or expected_post.baseline_signature != current.baseline_signature
            ):
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "Черновик не соответствует состоянию после прошлого применения — возврат невозможен.",
                            "The draft does not match the state after the previous application — rollback is not possible.",
                        ),
                    )
                )
            if (
                stored_previous.draft_id is not None
                and current.draft_id is not None
                and stored_previous.draft_id != current.draft_id
            ):
                return ChangesetToolResult(
                    error=ToolError(
                        kind="validation",
                        message=_localized(
                            ctx.deps.locale,
                            "Снимок относится к другому черновику — возврат невозможен.",
                            "The snapshot belongs to a different draft — rollback is not possible.",
                        ),
                    )
                )
            with ctx.deps.session_deps() as scoped:
                current_ids = [
                    pid for pid in current.slots.as_dict().values() if pid is not None
                ]
                previous_ids = [
                    pid
                    for pid in stored_previous.slots.as_dict().values()
                    if pid is not None
                ]
                current_products = fetch_references(
                    scoped.db, current_ids, include_inactive=True
                )
                previous_products = fetch_references(
                    scoped.db, previous_ids, include_inactive=True
                )
                changeset = reverse_change_set(
                    stored_previous,
                    current,
                    current_products=current_products,
                    previous_products=previous_products,
                    proposal_id=f"rollback-{ctx.deps.run_id}",
                    reversal_of=previous_snapshot_ref[:80],
                )
                if not changeset.changes:
                    message = unchanged_message(
                        None,
                        changeset.total_after
                        if changeset.total_after is not None
                        else changeset.total_before,
                        ctx.deps.locale,
                    )
                    ctx.deps.store_result("builder", "unchanged_message", message)
                    return ChangesetToolResult(
                        unchanged=True,
                        unchanged_message=message,
                        notes=[message],
                    )
                selection = {
                    slot: pid
                    for slot, pid in stored_previous.slots.as_dict().items()
                    if pid is not None
                }
                report = check_build_selection(selection, scoped)
                changeset = changeset.model_copy(
                    update={
                        "compatibility": report,
                        "outcome": "changes",
                        "operation": "rollback",
                        "allowed_slots": [change.slot for change in changeset.changes],
                        "removal_allowed": True,
                        "draft_id": current.draft_id,
                        "draft_revision": current.draft_revision,
                    }
                )
                violations = changeset_violations(changeset, current, auth)
                if violations:
                    logger.warning(
                        "uxo_proposal_rejected run_id=%s tool=propose_rollback "
                        "operation=rollback stage=tool reasons=%s",
                        ctx.deps.run_id,
                        violations[:6],
                    )
                    return ChangesetToolResult(
                        error=ToolError(
                            kind="validation",
                            message=_rejected_note(ctx.deps.locale, violations),
                        )
                    )
                rollback_targets = current.slots.as_dict()
                for change in changeset.changes:
                    rollback_targets[str(change.slot)] = change.new_product_id
                registered_id = _register_actionable_proposal(
                    ctx,
                    current,
                    auth,
                    rollback_targets,
                    total_price_rub=changeset.total_after,
                    budget_max_rub=None,
                )
                changeset = changeset.model_copy(update={"proposal_id": registered_id})
            ctx.deps.store_result("builder", "build_changeset", changeset)
            return ChangesetToolResult(build_changeset=changeset)
        except Exception as exc:
            return ChangesetToolResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="builder.propose_rollback"
                )
            )

    return agent


# --- Value agent tools ------------------------------------------------------


def _load_references(
    scoped: ScopedDeps, product_ids: list[int]
) -> list[ProductReference]:
    unique = list(
        dict.fromkeys(
            pid for pid in product_ids[:8] if isinstance(pid, int) and pid > 0
        )
    )
    refs = fetch_references(scoped.db, unique)
    return [refs[pid] for pid in unique if pid in refs]


def build_value_agent(model: Model) -> Agent[UXODeps, ValueResult]:
    agent: Agent[UXODeps, ValueResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=ValueResult,
        instructions=compose_instructions("value.md"),
        model_settings=default_model_settings(),
        tool_timeout=15,
        retries=0,
    )

    @agent.tool
    def get_current_prices(
        ctx: RunContext[UXODeps], product_ids: list[int]
    ) -> PriceSnapshot:
        """Return current confirmed RUB prices for real catalog product ids."""
        try:
            _guard_tool_call(
                ctx,
                "value.get_current_prices",
                {"product_ids": list(product_ids)[:16]},
            )
            with ctx.deps.session_deps() as scoped:
                refs = _load_references(scoped, product_ids)
            if not refs:
                return PriceSnapshot(
                    error=ToolError(
                        kind="not_found",
                        message="Товары не найдены в каталоге",
                    )
                )
            snapshot = PriceSnapshot(
                prices=[
                    PriceEntry(
                        product_id=ref.product_id,
                        name=ref.name,
                        price_rub=ref.price_rub,
                        availability=ref.availability,
                    )
                    for ref in refs
                ]
            )
            ctx.deps.store_result("value", "price_snapshot", snapshot)
            return snapshot
        except Exception as exc:
            return PriceSnapshot(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="value.get_current_prices"
                )
            )

    @agent.tool
    def compare_products(
        ctx: RunContext[UXODeps],
        product_ids: list[int],
        criteria: ValueCriteria,
    ) -> ProductComparisonResult:
        """Compare verified prices of real products; no invented benchmarks."""
        try:
            _guard_tool_call(
                ctx,
                "value.compare_products",
                {
                    "product_ids": list(product_ids)[:16],
                    "criteria": criteria.model_dump(mode="json"),
                },
            )
            with ctx.deps.session_deps() as scoped:
                refs = _load_references(scoped, product_ids)
            if not refs:
                return ProductComparisonResult(
                    error=ToolError(
                        kind="not_found",
                        message="Товары не найдены в каталоге",
                    )
                )
            comparison = compare_verified_prices(refs)
            summary: list[str] = []
            for entry in comparison.entries[:6]:
                summary.append(
                    f"{entry.name}: {entry.price_rub} ₽ ({entry.availability})"
                )
            if comparison.spread_rub is not None:
                summary.append(
                    f"Разница между крайними ценами: {comparison.spread_rub} ₽"
                )
            comparison_result = ProductComparisonResult(
                comparison=ProductComparison(
                    items=refs[:6], comparison=comparison, summary=summary[:6]
                )
            )
            if comparison_result.comparison is not None:
                ctx.deps.store_result(
                    "value", "value_comparison", comparison_result.comparison
                )
            return comparison_result
        except Exception as exc:
            return ProductComparisonResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="value.compare_products"
                )
            )

    @agent.tool
    def compare_configurations(
        ctx: RunContext[UXODeps],
        a: list[SlotProductId],
        b: list[SlotProductId],
    ) -> BuildPriceComparisonResult:
        """Compare the real total prices of two eight-slot selections."""
        try:
            _guard_tool_call(
                ctx,
                "value.compare_configurations",
                {
                    "a": [entry.model_dump() for entry in a[:8]],
                    "b": [entry.model_dump() for entry in b[:8]],
                },
            )
            with ctx.deps.session_deps() as scoped:
                ids = [entry.product_id for entry in a + b][:16]
                refs = fetch_references(scoped.db, ids)
            if len({entry.slot for entry in a}) != len(a) or len(
                {entry.slot for entry in b}
            ) != len(b):
                raise ValueError("Duplicate slot in configuration")
            total_a = sum(
                (refs[e.product_id].price_rub for e in a if e.product_id in refs),
                Decimal(0),
            )
            total_b = sum(
                (refs[e.product_id].price_rub for e in b if e.product_id in refs),
                Decimal(0),
            )
            ids_a = {e.product_id for e in a if e.product_id in refs}
            ids_b = {e.product_id for e in b if e.product_id in refs}
            return BuildPriceComparisonResult(
                comparison=BuildPriceComparison(
                    total_a=total_a,
                    total_b=total_b,
                    delta_rub=(total_b - total_a).quantize(Decimal("0.01")),
                    shared_product_ids=sorted(ids_a & ids_b)[:8],
                    unique_to_a=sorted(ids_a - ids_b)[:8],
                    unique_to_b=sorted(ids_b - ids_a)[:8],
                )
            )
        except Exception as exc:
            return BuildPriceComparisonResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="value.compare_configurations"
                )
            )

    @agent.tool
    def calculate_price_difference(
        ctx: RunContext[UXODeps], before_rub: Decimal, after_rub: Decimal
    ) -> MoneyDelta:
        """Exact Decimal difference between two confirmed RUB amounts."""
        try:
            _guard_tool_call(
                ctx,
                "value.calculate_price_difference",
                {"before_rub": str(before_rub), "after_rub": str(after_rub)},
            )
        except Exception as exc:  # pure arithmetic: safe to answer without a repeat
            logger.info(
                "uxo_tool_guard run_id=%s stage=value.calculate_price_difference error_class=%s",
                ctx.deps.run_id,
                type(exc).__name__,
            )
        return money_delta(before_rub, after_rub)

    @agent.tool
    def evaluate_budget(
        ctx: RunContext[UXODeps], product_ids: list[int], budget_rub: Decimal
    ) -> BudgetAssessmentResult:
        """Assess the exact total of selected products against a RUB budget."""
        try:
            _guard_tool_call(
                ctx,
                "value.evaluate_budget",
                {
                    "product_ids": list(product_ids)[:16],
                    "budget_rub": str(budget_rub),
                },
            )
            with ctx.deps.session_deps() as scoped:
                refs = _load_references(scoped, product_ids)
            if not refs:
                return BudgetAssessmentResult(
                    error=ToolError(kind="not_found", message="Товары не найдены")
                )
            total = sum((ref.price_rub for ref in refs), Decimal(0))
            remaining = (budget_rub - total).quantize(Decimal("0.01"))
            assessment = BudgetAssessment(
                budget_rub=budget_rub,
                total_rub=total,
                remaining_rub=remaining,
                within_budget=total <= budget_rub,
                over_budget_by_rub=max(Decimal(0), -remaining),
                items=[
                    PriceEntry(
                        product_id=ref.product_id,
                        name=ref.name,
                        price_rub=ref.price_rub,
                        availability=ref.availability,
                    )
                    for ref in refs
                ],
            )
            ctx.deps.store_result("value", "budget_assessment", assessment)
            return BudgetAssessmentResult(assessment=assessment)
        except Exception as exc:
            return BudgetAssessmentResult(
                error=tool_error_from(
                    exc, run_id=ctx.deps.run_id, stage="value.evaluate_budget"
                )
            )

    return agent


# Helper symbols used by the value/catalog handlers in tests and internal flows.
__all__ = [
    "BuildChangeSet",
    "BuildProposal",
    "BuildReview",
    "assess_value",
    "build_builder_agent",
    "build_catalog_agent",
    "build_value_agent",
    "classify_exception",
    "compare_verified_prices",
    "evaluate_upgrade",
    "optimize_within_budget",
    "review_build",
    "snapshot_with_slots",
    "summarize_tradeoffs",
    "tool_error_from",
]
