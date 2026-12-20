"""Catalog, Builder and Value specialist agents and their model-visible tools.

Every tool is read-only or proposal-only, Pydantic-validated and registered on the
one agent allowed to use it. Database writes, SQL, shell, HTTP and admin actions are
never exposed.

Each DB-touching tool opens its own short-lived SQLAlchemy session through
`UXODeps.session_deps()`; no live Session is shared between concurrent tool calls
or kept alive after the HTTP endpoint that created the request context returns.
"""

from __future__ import annotations

import logging
from decimal import Decimal
from typing import Literal, cast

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
    RunTimedOut,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.models import Model
from sqlalchemy import select

from app.ai.dependencies import ScopedDeps, UXODeps
from app.ai.guards import (
    DelegationBudgetExceeded,
    DelegationRejected,
    ModelBudgetExceededError,
    ModelRateLimitExceededError,
    RateLimitExceededError,
)
from app.ai.model import default_model_settings
from app.ai.prompt_loader import compose_instructions
from app.ai.schemas import (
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
from app.ai.skills.builder.build_diff.handler import snapshot_with_slots
from app.ai.skills.builder.build_review.handler import review_build
from app.ai.skills.builder.build_rollback.handler import reverse_change_set
from app.ai.skills.builder.build_upgrade.handler import propose_upgrades
from app.ai.skills.builder.compatibility_analysis.handler import (
    check_build_selection,
)
from app.ai.skills.builder.pc_configuration.handler import (
    build_proposal_from_selection,
    construct_build,
)
from app.ai.skills.catalog.product_filtering.handler import filter_candidates
from app.ai.skills.catalog.product_identification.handler import (
    resolve_product_identity,
)
from app.ai.skills.catalog.product_recommendation.handler import rank_candidates
from app.ai.skills.catalog.product_search.handler import (
    SLOT_CATEGORY_SLUGS,
    fetch_references,
    search_catalog,
    to_product_reference,
)
from app.ai.skills.catalog.specification_analysis.handler import (
    extract_verified_specs,
)
from app.ai.skills.value.budget_optimization.handler import optimize_within_budget
from app.ai.skills.value.price_comparison.handler import compare_verified_prices
from app.ai.skills.value.price_performance.handler import assess_value
from app.ai.skills.value.tradeoff_explanation.handler import summarize_tradeoffs
from app.ai.skills.value.upgrade_evaluation.handler import evaluate_upgrade, money_delta
from app.models import SavedBuildItem
from app.schemas.build import VALID_SLOTS, Slot
from app.services import build_service
from app.services import catalog as catalog_service
from app.services import compatibility as compatibility_service
from app.services.errors import ServiceError

logger = logging.getLogger("app.ai.agents")

_ERROR_MESSAGES: dict[str, str] = {
    "unauthorized": "Требуется авторизация",
    "not_found": "Запись не найдена",
    "validation": "Некорректные параметры запроса",
    "schema_error": "Некорректный формат данных от сервиса ИИ",
    "unavailable": "Сервис ИИ временно недоступен",
    "budget_exceeded": "Превышен бюджет выполнения запроса",
    "timeout": "Превышено время ожидания операции",
    "rate_limited": "Слишком много запросов к сервису ИИ; повторите позже",
    "provider_error": "Ошибка сервиса ИИ",
    "rejected": "Повторный вызов специалиста отклонён",
    "unknown": "Операция не выполнена",
}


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


def classify_exception(exc: BaseException) -> tuple[str, str]:
    """Map an exception chain to a typed ToolError kind and safe message.

    The whole `__cause__`/`__context__` chain is inspected so wrappers do not hide
    the underlying timeout/provider/authorization failure. Raw exception text is
    never returned to the model or UI for provider/internal failures.
    """
    chain: list[BaseException] = []
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__

    kind = "unknown"
    for error in chain:
        if isinstance(
            error, (RunTimedOut, ModelTimeoutError, ModelRequestTimeout, TimeoutError)
        ):
            kind = "timeout"
            break
        if isinstance(
            error,
            (UsageLimitExceeded, ModelQuotaExceededError, ModelBudgetExceededError),
        ):
            kind = "budget_exceeded"
            break
        if isinstance(
            error,
            (RateLimitExceededError, ModelRateLimitError, ModelRateLimitExceededError),
        ):
            kind = "rate_limited"
            break
        if isinstance(error, DelegationRejected):
            if error.code == "deadline_exceeded":
                kind = "timeout"
            elif error.code == "budget_exceeded":
                kind = "budget_exceeded"
            else:
                kind = "rejected"
            break
        if isinstance(error, DelegationBudgetExceeded):
            kind = "budget_exceeded"
            break
        if isinstance(error, PermissionError):
            kind = "unauthorized"
            break
        if isinstance(error, LookupError):
            kind = "not_found"
            break
        if isinstance(error, ServiceError):
            if error.status_code == 429:
                kind = "rate_limited"
            elif error.status_code in (401, 403):
                kind = "unauthorized"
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
                kind = "unauthorized"
            elif status == 404:
                kind = "not_found"
            elif status == 408 or status == 504:
                kind = "timeout"
            elif status == 429:
                kind = "rate_limited"
            elif status in (400, 422):
                kind = "provider_error"
            elif status in (502, 503):
                kind = "unavailable"
            else:
                kind = "provider_error"
            break
        if isinstance(error, ModelAuthenticationError):
            kind = "unauthorized"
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
            kind = "unavailable"
            break
        if isinstance(error, ModelAPIError):
            api_status = _status_code(error)
            if api_status == 429:
                kind = "rate_limited"
            elif api_status in (401, 403):
                kind = "unauthorized"
            elif api_status in (408, 504):
                kind = "timeout"
            else:
                kind = "provider_error"
            break
        if isinstance(error, (ValidationError, UnexpectedModelBehavior)):
            kind = "schema_error"
            break
        if isinstance(error, ValueError):
            kind = "validation"
            break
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
) -> ToolError:
    kind, message = classify_exception(exc)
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
    return ToolError(kind=kind, message=message)  # type: ignore[arg-type]


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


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
            return CatalogResult(products=page.items, notes=page.notes)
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
    def get_product_availability(
        ctx: RunContext[UXODeps], product_id: int
    ) -> AvailabilityResult:
        """Read active/stock state of one real catalog product."""
        try:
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
    page_size = max(8, min(24, per_slot_limit * 3))
    ids_by_category: dict[str, list[int]] = {}
    all_ids: list[int] = []
    for slug in category_slugs:
        page = catalog_service.list_products(
            scoped.db,
            page=1,
            page_size=page_size,
            categories=[slug],
            sort="price_asc",
        )
        ids = [item.id for item in page.items]
        ids_by_category[slug] = ids
        for pid in ids:
            if pid not in all_ids:
                all_ids.append(pid)
    if not all_ids:
        return {slot: [] for slot in slots}
    details = catalog_service.get_active_products_by_ids(scoped.db, all_ids)
    refs_by_id = {pid: to_product_reference(detail) for pid, detail in details.items()}
    pools: dict[str, list[ProductReference]] = {}
    for slot in slots:
        collected: list[ProductReference] = []
        seen: set[int] = set()
        for slug in SLOT_CATEGORY_SLUGS.get(slot, (slot,)):
            for pid in ids_by_category.get(slug, []):
                if pid in seen or pid not in refs_by_id:
                    continue
                seen.add(pid)
                collected.append(refs_by_id[pid])
                if len(collected) >= per_slot_limit:
                    break
            if len(collected) >= per_slot_limit:
                break
        pools[slot] = collected
    return pools


def build_builder_agent(model: Model) -> Agent[UXODeps, BuilderResult]:
    agent: Agent[UXODeps, BuilderResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=BuilderResult,
        instructions=compose_instructions("builder.md"),
        model_settings=default_model_settings(),
        tool_timeout=25,
        retries=0,
    )

    @agent.tool
    def get_current_configuration(ctx: RunContext[UXODeps]) -> SnapshotResult:
        """Return the validated current draft snapshot supplied with this request."""
        snapshot = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
        return SnapshotResult(snapshot=snapshot)

    @agent.tool
    def list_saved_builds(ctx: RunContext[UXODeps]) -> OwnedBuildList:
        """List saved builds of the authenticated customer only."""
        if ctx.deps.user is None:
            return OwnedBuildList(
                error=ToolError(kind="unauthorized", message="Требуется авторизация")
            )
        try:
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
            selection: dict[str, int] = {}
            for entry in slots[:8]:
                if entry.slot in selection:
                    raise ValueError(f"Duplicate slot: {entry.slot}")
                selection[entry.slot] = entry.product_id
            with ctx.deps.session_deps() as scoped:
                report = check_build_selection(selection, scoped)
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
                    return CatalogResult(
                        products=[item.product for item in ranked.items][
                            : requirements.limit
                        ]
                    )
                page = search_catalog(
                    CatalogSearchFilters(
                        category_slug=requirements.category_slug,
                        max_price_rub=budget,
                        in_stock_only=requirements.in_stock_only,
                        limit=requirements.limit,
                        sort="price_asc",
                    ),
                    scoped,
                )
                return CatalogResult(products=page.items, notes=page.notes)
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
        directly.
        """
        try:
            baseline = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            selections: dict[str, int | None] = dict(baseline.slots.as_dict())
            with ctx.deps.session_deps() as scoped:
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
                    proposal = build_proposal_from_selection(
                        selections,
                        products,
                        baseline=baseline,
                        proposal_id=f"proposal-{slots_signature(selections)}",
                        reason=requirements.purpose
                        or "Предложение на основе каталога.",
                    )
                else:
                    existing_ids = [
                        pid for pid in selections.values() if pid is not None
                    ]
                    baseline_products = fetch_references(
                        scoped.db, existing_ids, include_inactive=True
                    )
                    target_slots: list[Slot] = (
                        [requirements.slot]
                        if requirements.slot
                        else [
                            cast(Slot, slot)
                            for slot in VALID_SLOTS
                            if selections.get(slot) is None
                        ]
                    )
                    pools = _load_candidate_pools(
                        scoped,
                        target_slots,
                        per_slot_limit=max(6, min(10, requirements.limit * 2)),
                    )
                    proposal = construct_build(
                        requirements,
                        pools,
                        baseline=baseline,
                        baseline_products=baseline_products,
                    )
                selection: dict[str, int] = {
                    str(item.slot): item.product_id
                    for item in proposal.items
                    if item.product_id is not None
                }
                if selection:
                    report = check_build_selection(selection, scoped)
                    proposal = proposal.model_copy(update={"compatibility": report})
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
            if not changes:
                raise ValueError("Список изменений пуст")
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
            stored_previous = ctx.deps.previous_snapshot
            if stored_previous is None:
                return ChangesetToolResult(
                    error=ToolError(
                        kind="not_found",
                        message="Нет проверенного предыдущего снимка конфигурации",
                    )
                )
            if (
                stored_previous.owner_scope
                and stored_previous.owner_scope != ctx.deps.owner_scope
            ):
                return ChangesetToolResult(
                    error=ToolError(
                        kind="unauthorized",
                        message="Снимок принадлежит другой сессии",
                    )
                )
            current = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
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
                if changeset.changes:
                    selection = {
                        slot: pid
                        for slot, pid in stored_previous.slots.as_dict().items()
                        if pid is not None
                    }
                    report = check_build_selection(selection, scoped)
                    changeset = changeset.model_copy(update={"compatibility": report})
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
            with ctx.deps.session_deps() as scoped:
                refs = _load_references(scoped, product_ids)
            if not refs:
                return PriceSnapshot(
                    error=ToolError(
                        kind="not_found",
                        message="Товары не найдены в каталоге",
                    )
                )
            return PriceSnapshot(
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
            return ProductComparisonResult(
                comparison=ProductComparison(
                    items=refs[:6], comparison=comparison, summary=summary[:6]
                )
            )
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
        return money_delta(before_rub, after_rub)

    @agent.tool
    def evaluate_budget(
        ctx: RunContext[UXODeps], product_ids: list[int], budget_rub: Decimal
    ) -> BudgetAssessmentResult:
        """Assess the exact total of selected products against a RUB budget."""
        try:
            with ctx.deps.session_deps() as scoped:
                refs = _load_references(scoped, product_ids)
            if not refs:
                return BudgetAssessmentResult(
                    error=ToolError(kind="not_found", message="Товары не найдены")
                )
            total = sum((ref.price_rub for ref in refs), Decimal(0))
            remaining = (budget_rub - total).quantize(Decimal("0.01"))
            return BudgetAssessmentResult(
                assessment=BudgetAssessment(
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
            )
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
