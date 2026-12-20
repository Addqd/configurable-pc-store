"""Catalog, Builder and Value specialist agents and their model-visible tools.

Every tool is read-only or proposal-only, Pydantic-validated and registered on the
one agent allowed to use it. Database writes, SQL, shell, HTTP and admin actions are
never exposed.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Literal, cast

from pydantic_ai import Agent, RunContext
from pydantic_ai.models import Model
from sqlalchemy import select

from app.ai.dependencies import UXODeps
from app.ai.guards import DelegationBudgetExceeded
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


def tool_error_from(exc: Exception) -> ToolError:
    if isinstance(exc, PermissionError):
        return ToolError(
            kind="unauthorized", message="РўСЂРµР±СѓРµС‚СЃСЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ"
        )
    if isinstance(exc, LookupError):
        return ToolError(kind="not_found", message="Р—Р°РїРёСЃСЊ РЅРµ РЅР°Р№РґРµРЅР°")
    if isinstance(exc, DelegationBudgetExceeded):
        return ToolError(
            kind="budget_exceeded",
            message="РџСЂРµРІС‹С€РµРЅ Р±СЋРґР¶РµС‚ РґРµР»РµРіРёСЂРѕРІР°РЅРёСЏ",
        )
    if isinstance(exc, ServiceError):
        kind: Literal["unavailable", "validation"] = (
            "unavailable" if exc.status_code >= 500 else "validation"
        )
        return ToolError(kind=kind, message=exc.message[:300])
    if isinstance(exc, ValueError):
        return ToolError(kind="validation", message=str(exc)[:300])
    return ToolError(kind="unknown", message="РћРїРµСЂР°С†РёСЏ РЅРµ РІС‹РїРѕР»РЅРµРЅР°")


def _empty_snapshot(deps: UXODeps) -> BuildSnapshot:
    slots: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
    return BuildSnapshot(
        slots=BuildSlots(**slots),
        baseline_signature=slots_signature(slots),
        editing_build_id=None,
        owner_scope=deps.owner_scope,
        source="current_draft",
    )


# в”Ђв”Ђ Catalog agent tools в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def build_catalog_agent(model: Model) -> Agent[UXODeps, CatalogResult]:
    agent: Agent[UXODeps, CatalogResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=CatalogResult,
        instructions=compose_instructions("catalog.md"),
        model_settings=default_model_settings(),
        tool_timeout=20,
        retries=1,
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
            page = search_catalog(filters, ctx.deps)
            return CatalogResult(products=page.items, notes=page.notes)
        except Exception as exc:
            return CatalogResult(error=tool_error_from(exc))

    @agent.tool
    def get_product_details(
        ctx: RunContext[UXODeps],
        product_id: int | None = None,
        slug: str | None = None,
    ) -> ProductDetailsResult:
        """Return one real product with its verified stored characteristics."""
        try:
            detail = None
            if product_id is not None:
                detail = catalog_service.get_active_product_by_id(
                    ctx.deps.db, product_id
                )
            elif slug:
                detail = catalog_service.get_product_by_slug(ctx.deps.db, slug)
            else:
                return ProductDetailsResult(
                    error=ToolError(
                        kind="validation",
                        message="РЈРєР°Р¶РёС‚Рµ product_id РёР»Рё slug",
                    )
                )
            if detail is None:
                return ProductDetailsResult(
                    error=ToolError(
                        kind="not_found",
                        message="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ РІ РєР°С‚Р°Р»РѕРіРµ",
                    )
                )
            return ProductDetailsResult(
                product=to_product_reference(detail),
                specs=extract_verified_specs(detail)[:30],
            )
        except Exception as exc:
            return ProductDetailsResult(error=tool_error_from(exc))

    @agent.tool
    def get_category_filters(
        ctx: RunContext[UXODeps], category_slug: str | None = None
    ) -> CatalogFilterOptions:
        """Return real catalog filter options (categories, types, colors, brands)."""
        try:
            options = catalog_service.get_filter_options(
                ctx.deps.db,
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
        except Exception:
            return CatalogFilterOptions(category_slug=category_slug)

    @agent.tool
    def identify_product(ctx: RunContext[UXODeps], query: str) -> ProductIdentityResult:
        """Resolve an exact product slug, id or unique name; never guesses."""
        try:
            product = resolve_product_identity(query, ctx.deps)
            if product is None:
                return ProductIdentityResult(found=False)
            return ProductIdentityResult(found=True, product=product)
        except Exception as exc:
            return ProductIdentityResult(error=tool_error_from(exc))

    @agent.tool
    def get_product_images(
        ctx: RunContext[UXODeps], product_id: int
    ) -> ProductImagesResult:
        """Return the authoritative gallery URLs and cover image of one product."""
        try:
            detail = catalog_service.get_active_product_by_id(ctx.deps.db, product_id)
            if detail is None:
                return ProductImagesResult(
                    error=ToolError(
                        kind="not_found", message="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ"
                    )
                )
            return ProductImagesResult(
                images=ProductImages(
                    product_id=detail.id,
                    cover_image_url=detail.cover_image_url,
                    images=[image.url for image in detail.images][:10],
                )
            )
        except Exception as exc:
            return ProductImagesResult(error=tool_error_from(exc))

    @agent.tool
    def get_product_availability(
        ctx: RunContext[UXODeps], product_id: int
    ) -> AvailabilityResult:
        """Read active/stock state of one real catalog product."""
        try:
            detail = catalog_service.get_active_product_by_id(ctx.deps.db, product_id)
            if detail is None:
                return AvailabilityResult(
                    product_id=product_id,
                    error=ToolError(
                        kind="not_found", message="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ"
                    ),
                )
            return AvailabilityResult(
                product_id=detail.id,
                is_active=detail.is_active,
                availability=availability_of(
                    is_active=detail.is_active, stock_quantity=detail.stock_quantity
                ),
                stock_quantity=detail.stock_quantity,
            )
        except Exception as exc:
            return AvailabilityResult(product_id=product_id, error=tool_error_from(exc))

    return agent


# в”Ђв”Ђ Builder agent tools в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def _products_for_slot(ctx: RunContext[UXODeps], slot: Slot) -> list[ProductReference]:
    slugs = SLOT_CATEGORY_SLUGS.get(slot, ())
    collected: dict[int, ProductReference] = {}
    for slug in slugs:
        page = search_catalog(
            CatalogSearchFilters(category_slug=slug, limit=8, sort="price_asc"),
            ctx.deps,
        )
        for product in page.items:
            collected.setdefault(product.product_id, product)
    return list(collected.values())


def build_builder_agent(model: Model) -> Agent[UXODeps, BuilderResult]:
    agent: Agent[UXODeps, BuilderResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=BuilderResult,
        instructions=compose_instructions("builder.md"),
        model_settings=default_model_settings(),
        tool_timeout=25,
        retries=1,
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
                error=ToolError(
                    kind="unauthorized",
                    message="РўСЂРµР±СѓРµС‚СЃСЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ",
                )
            )
        try:
            builds = build_service.list_builds(ctx.deps.db, ctx.deps.user.id)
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
            return OwnedBuildList(error=tool_error_from(exc))

    @agent.tool
    def get_saved_build(ctx: RunContext[UXODeps], build_id: int) -> SavedBuildResult:
        """Read one owner-scoped saved build; foreign ids reveal nothing."""
        if ctx.deps.user is None:
            return SavedBuildResult(
                error=ToolError(
                    kind="unauthorized",
                    message="РўСЂРµР±СѓРµС‚СЃСЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ",
                )
            )
        try:
            build = build_service.get_build(ctx.deps.db, build_id, ctx.deps.user.id)
            if build is None:
                return SavedBuildResult(
                    error=ToolError(
                        kind="not_found", message="РЎР±РѕСЂРєР° РЅРµ РЅР°Р№РґРµРЅР°"
                    )
                )
            rows = ctx.deps.db.scalars(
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
                    owner_scope=f"user:{ctx.deps.user.id}",
                    source="saved_build",
                )
            )
        except Exception as exc:
            return SavedBuildResult(error=tool_error_from(exc))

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
            return CompatibilityToolResult(
                report=check_build_selection(selection, ctx.deps)
            )
        except Exception as exc:
            return CompatibilityToolResult(error=tool_error_from(exc))

    @agent.tool
    def get_component_candidates(
        ctx: RunContext[UXODeps], requirements: ComponentRequirements
    ) -> CatalogResult:
        """Find real candidate components via Catalog search (never invented)."""
        try:
            budget = requirements.budget_rub
            if requirements.slot:
                products = filter_candidates(
                    _products_for_slot(ctx, requirements.slot),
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
            category = requirements.category_slug
            page = search_catalog(
                CatalogSearchFilters(
                    category_slug=category,
                    max_price_rub=budget,
                    in_stock_only=requirements.in_stock_only,
                    limit=requirements.limit,
                    sort="price_asc",
                ),
                ctx.deps,
            )
            return CatalogResult(products=page.items, notes=page.notes)
        except Exception as exc:
            return CatalogResult(error=tool_error_from(exc))

    @agent.tool
    def create_build_proposal(
        ctx: RunContext[UXODeps],
        requirements: ComponentRequirements,
        product_ids: list[SlotProductId] | None = None,
    ) -> ProposalToolResult:
        """Create a typed eight-slot proposal from validated real product ids."""
        try:
            baseline = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            selections: dict[str, int | None] = {slot: None for slot in VALID_SLOTS}
            if product_ids:
                seen: set[str] = set()
                requested: dict[int, ProductReference] = {}
                refs = fetch_references(
                    ctx.deps.db, [entry.product_id for entry in product_ids[:8]]
                )
                for entry in product_ids[:8]:
                    if entry.slot in seen:
                        raise ValueError(f"Duplicate slot: {entry.slot}")
                    seen.add(entry.slot)
                    ref = refs.get(entry.product_id)
                    if ref is None:
                        raise ValueError(f"Product {entry.product_id} is not available")
                    slot_check = compatibility_service.check_slot_compatibility(
                        ctx.deps.db, entry.product_id, entry.slot
                    )
                    if slot_check.status != "compatible":
                        raise ValueError(f"{entry.slot}: {slot_check.message}")
                    selections[entry.slot] = entry.product_id
                    requested[entry.product_id] = ref
                proposal = build_proposal_from_selection(
                    selections,
                    requested,
                    baseline=baseline,
                    proposal_id=f"proposal-{slots_signature(selections)}",
                    reason=requirements.purpose
                    or "РџСЂРµРґР»РѕР¶РµРЅРёРµ РЅР° РѕСЃРЅРѕРІРµ РєР°С‚Р°Р»РѕРіР°.",
                )
            else:
                candidates: dict[str, list[ProductReference]] = {}
                target_slots: list[Slot] = (
                    [requirements.slot]
                    if requirements.slot
                    else [cast(Slot, slot) for slot in VALID_SLOTS]
                )
                for slot in target_slots:
                    if selections.get(slot) is None:
                        candidates[slot] = _products_for_slot(ctx, slot)
                requirements = requirements.model_copy(
                    update={"limit": max(1, min(5, requirements.limit))}
                )
                proposal = construct_build(requirements, candidates, baseline=baseline)
            chosen = {
                pid
                for pid in (
                    slot.product.product_id if slot.product else None
                    for slot in proposal.items
                )
                if pid is not None
            }
            if chosen:
                selection: dict[str, int] = {
                    str(entry.slot): entry.product.product_id
                    for entry in proposal.items
                    if entry.product is not None
                }
                report = check_build_selection(selection, ctx.deps)
                proposal = proposal.model_copy(update={"compatibility": report})
            return ProposalToolResult(build_proposal=proposal)
        except Exception as exc:
            return ProposalToolResult(error=tool_error_from(exc))

    @agent.tool
    def create_build_changeset(
        ctx: RunContext[UXODeps],
        changes: list[SlotProductId],
        reason: str = "",
    ) -> ChangesetToolResult:
        """Create an explicit add/replace/remove change set against the current draft."""
        try:
            if not changes:
                raise ValueError("РЎРїРёСЃРѕРє РёР·РјРµРЅРµРЅРёР№ РїСѓСЃС‚")
            baseline = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            refs = fetch_references(
                ctx.deps.db, [entry.product_id for entry in changes[:8]]
            )
            candidates: dict[str, ProductReference | None] = {}
            for entry in changes[:8]:
                ref = refs.get(entry.product_id)
                if ref is None:
                    raise ValueError(f"Product {entry.product_id} is not available")
                slot_check = compatibility_service.check_slot_compatibility(
                    ctx.deps.db, entry.product_id, entry.slot
                )
                if slot_check.status != "compatible":
                    raise ValueError(f"{entry.slot}: {slot_check.message}")
                candidates[entry.slot] = ref
            changeset = propose_upgrades(
                baseline,
                candidates,
                proposal_id=f"changeset-{ctx.deps.run_id}",
                reason=reason[:300],
            )
            if changeset.changes:
                after_slots = baseline.slots.as_dict()
                for entry in changes[:8]:
                    after_slots[entry.slot] = entry.product_id
                selection = {
                    slot: pid for slot, pid in after_slots.items() if pid is not None
                }
                report = check_build_selection(selection, ctx.deps)
                changeset = changeset.model_copy(update={"compatibility": report})
            return ChangesetToolResult(build_changeset=changeset)
        except Exception as exc:
            return ChangesetToolResult(error=tool_error_from(exc))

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
                        message="РќРµС‚ РїСЂРѕРІРµСЂРµРЅРЅРѕРіРѕ РїСЂРµРґС‹РґСѓС‰РµРіРѕ СЃРЅРёРјРєР° РєРѕРЅС„РёРіСѓСЂР°С†РёРё",
                    )
                )
            current = ctx.deps.draft_snapshot or _empty_snapshot(ctx.deps)
            changeset = reverse_change_set(
                stored_previous,
                current,
                proposal_id=f"rollback-{ctx.deps.run_id}",
                reversal_of=previous_snapshot_ref[:80],
            )
            if changeset.changes:
                refs = fetch_references(
                    ctx.deps.db,
                    [
                        change.new_product_id
                        for change in changeset.changes
                        if change.new_product_id is not None
                    ],
                )
                changeset = changeset.model_copy(
                    update={
                        "changes": [
                            change.model_copy(
                                update={
                                    "new_product": refs.get(change.new_product_id)
                                    if change.new_product_id
                                    else None
                                }
                            )
                            for change in changeset.changes
                        ]
                    }
                )
                selection = {
                    slot: pid
                    for slot, pid in stored_previous.slots.as_dict().items()
                    if pid is not None
                }
                report = check_build_selection(selection, ctx.deps)
                changeset = changeset.model_copy(update={"compatibility": report})
            return ChangesetToolResult(build_changeset=changeset)
        except Exception as exc:
            return ChangesetToolResult(error=tool_error_from(exc))

    return agent


# в”Ђв”Ђ Value agent tools в”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђв”Ђ


def _load_references(
    ctx: RunContext[UXODeps], product_ids: list[int]
) -> list[ProductReference]:
    unique = list(
        dict.fromkeys(
            pid for pid in product_ids[:8] if isinstance(pid, int) and pid > 0
        )
    )
    refs = fetch_references(ctx.deps.db, unique)
    return [refs[pid] for pid in unique if pid in refs]


def build_value_agent(model: Model) -> Agent[UXODeps, ValueResult]:
    agent: Agent[UXODeps, ValueResult] = Agent(
        model,
        deps_type=UXODeps,
        output_type=ValueResult,
        instructions=compose_instructions("value.md"),
        model_settings=default_model_settings(),
        tool_timeout=15,
        retries=1,
    )

    @agent.tool
    def get_current_prices(
        ctx: RunContext[UXODeps], product_ids: list[int]
    ) -> PriceSnapshot:
        """Return current confirmed RUB prices for real catalog product ids."""
        refs = _load_references(ctx, product_ids)
        if not refs:
            return PriceSnapshot(
                error=ToolError(
                    kind="not_found",
                    message="РўРѕРІР°СЂС‹ РЅРµ РЅР°Р№РґРµРЅС‹ РІ РєР°С‚Р°Р»РѕРіРµ",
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

    @agent.tool
    def compare_products(
        ctx: RunContext[UXODeps],
        product_ids: list[int],
        criteria: ValueCriteria,
    ) -> ProductComparisonResult:
        """Compare verified prices of real products; no invented benchmarks."""
        refs = _load_references(ctx, product_ids)
        if not refs:
            return ProductComparisonResult(
                error=ToolError(
                    kind="not_found",
                    message="РўРѕРІР°СЂС‹ РЅРµ РЅР°Р№РґРµРЅС‹ РІ РєР°С‚Р°Р»РѕРіРµ",
                )
            )
        comparison = compare_verified_prices(refs)
        summary: list[str] = []
        for entry in comparison.entries[:6]:
            summary.append(
                f"{entry.name}: {entry.price_rub} в‚Ѕ ({entry.availability})"
            )
        if comparison.spread_rub is not None:
            summary.append(
                f"Р Р°Р·РЅРёС†Р° РјРµР¶РґСѓ РєСЂР°Р№РЅРёРјРё С†РµРЅР°РјРё: {comparison.spread_rub} в‚Ѕ"
            )
        return ProductComparisonResult(
            comparison=ProductComparison(
                items=refs[:6], comparison=comparison, summary=summary[:6]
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
            ids = [entry.product_id for entry in a + b][:16]
            refs = fetch_references(ctx.deps.db, ids)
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
            return BuildPriceComparisonResult(error=tool_error_from(exc))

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
            refs = _load_references(ctx, product_ids)
            if not refs:
                return BudgetAssessmentResult(
                    error=ToolError(
                        kind="not_found", message="РўРѕРІР°СЂС‹ РЅРµ РЅР°Р№РґРµРЅС‹"
                    )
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
            return BudgetAssessmentResult(error=tool_error_from(exc))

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
    "compare_verified_prices",
    "evaluate_upgrade",
    "optimize_within_budget",
    "review_build",
    "snapshot_with_slots",
    "summarize_tradeoffs",
    "tool_error_from",
]
