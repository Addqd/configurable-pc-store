"""Strict Pydantic contracts of the UXO multi-agent system.

Every model-visible tool, every AG-UI structured result and the deterministic
proposal-validation endpoint share these DTOs. Values that cannot be proven by
the backend stay `None` / `"unknown"` — the schema never forces invented prices,
stock or compatibility.
"""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.build import VALID_SLOTS, Slot

Availability = Literal["in_stock", "out_of_stock", "unknown"]
CompatibilityOverall = Literal["compatible", "incompatible", "unknown"]
ApplyMode = Literal[
    "fill_empty", "review_replacements", "replace_all_with_confirmation"
]
ChangeOperation = Literal["add", "replace", "remove"]
# Deterministic operation authorization derived server-side from the customer's
# message, verified draft and resolved context. A model cannot widen it.
AuthorizedOperation = Literal[
    "general", "review", "new_build", "modify_slots", "rollback"
]
# Structured rejection codes of the proposal validation endpoint. The frontend
# maps each code to its own localized message instead of collapsing every
# exception into one generic "validation unavailable" text.
ValidationErrorCode = Literal[
    "ok",
    "malformed_proposal",
    "unauthorized_operation",
    "stale_proposal",
    "changed_draft",
    "changed_price",
    "unavailable_product",
    "invalid_category",
    "compatibility_failure",
    "budget_exceeded",
    "proposal_expired",
]
IntentKind = Literal[
    "general",
    "store_info",
    "product_search",
    "build_new",
    "build_review",
    "build_upgrade",
    "price_comparison",
    "rollback_request",
]
SpecialistId = Literal["catalog", "builder", "value"]
BlockKind = Literal[
    "text", "products", "build_proposal", "build_changeset", "compatibility_report"
]
# Honest completion state of one specialist result. `partial` means a validated
# backend result survived a later model/limit/timeout failure.
ResultStatus = Literal[
    "success",
    "partial",
    "clarification",
    "no_results",
    "rejected",
    "cancelled",
    "failed",
]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ── Catalog ──────────────────────────────────────────────────────────────────


class ProductReference(StrictModel):
    """One real catalog product, safe to render as a compact card."""

    product_id: int = Field(gt=0)
    slug: str
    name: str
    category_slug: str
    category_name: str | None = None
    product_type_name: str | None = None
    manufacturer_name: str | None = None
    image_url: str
    price_rub: Decimal
    short_specs: list[str] = Field(default_factory=list, max_length=6)
    is_active: bool
    availability: Availability
    stock_quantity: int | None = None
    product_url: str


class ProductImages(StrictModel):
    product_id: int
    cover_image_url: str
    images: list[str] = Field(default_factory=list)


class SpecEvidence(StrictModel):
    code: str
    name: str
    value: str | None = None
    display_value: str | None = None
    unit: str | None = None
    data_type: str = "string"
    verified: Literal[True] = True


class CatalogSearchFilters(StrictModel):
    query: str | None = Field(default=None, max_length=120)
    category_slug: str | None = Field(default=None, max_length=64)
    manufacturer_slug: str | None = Field(default=None, max_length=64)
    max_price_rub: Decimal | None = Field(default=None, gt=0)
    min_price_rub: Decimal | None = Field(default=None, ge=0)
    in_stock_only: bool = False
    limit: int = Field(default=6, ge=1, le=12)
    sort: Literal["relevance", "price_asc", "price_desc", "newest"] = "relevance"


class ProductPage(StrictModel):
    items: list[ProductReference] = Field(default_factory=list, max_length=12)
    total: int = 0
    page: int = 1
    page_size: int = 6
    category_slug: str | None = None
    notes: list[str] = Field(default_factory=list, max_length=4)


class CatalogFilterOptions(StrictModel):
    category_slug: str | None = None
    categories: list[dict[str, str]] = Field(default_factory=list, max_length=40)
    types: list[dict[str, str]] = Field(default_factory=list, max_length=60)
    colors: list[str] = Field(default_factory=list, max_length=40)
    manufacturers: list[dict[str, str]] = Field(default_factory=list, max_length=60)
    error: ToolError | None = None


class ToolError(StrictModel):
    """Typed, safe failure category. Never carries raw exception/provider text."""

    kind: Literal[
        # generic (kept for compatibility when evidence is insufficient)
        "unauthorized",
        "not_found",
        "validation",
        "schema_error",
        "unavailable",
        "budget_exceeded",
        "timeout",
        "rate_limited",
        "provider_error",
        "rejected",
        "unknown",
        # specific execution diagnostics
        "request_limit_exceeded",
        "tool_calls_limit_exceeded",
        "aggregate_budget_exceeded",
        "run_timeout",
        "specialist_timeout",
        "tool_timeout",
        "provider_timeout",
        "provider_rate_limited",
        "provider_quota_exceeded",
        "provider_unavailable",
        "database_error",
        "authorization_error",
        "duplicate_delegation",
        "duplicate_tool_call",
        "cancelled",
        "insufficient_info",
        "no_results",
        "capacity_exceeded",
    ]
    message: str = Field(max_length=300)


# ── Catalog skill inputs/outputs ─────────────────────────────────────────────


class FilterCriteria(StrictModel):
    category_slugs: list[str] = Field(default_factory=list, max_length=12)
    max_price_rub: Decimal | None = Field(default=None, gt=0)
    min_price_rub: Decimal | None = Field(default=None, ge=0)
    in_stock_only: bool = False
    required_specs: list[str] = Field(default_factory=list, max_length=8)
    manufacturer_contains: str | None = Field(default=None, max_length=60)


class RecommendationRequirements(StrictModel):
    budget_rub: Decimal | None = Field(default=None, gt=0)
    category_slug: str | None = None
    in_stock_only: bool = True
    preferred_specs: list[str] = Field(default_factory=list, max_length=8)
    # Explicit, unit-normalized customer constraints (hard) and preferences (soft).
    min_capacity_gb: Decimal | None = Field(default=None, gt=0)
    max_noise_dba: Decimal | None = Field(default=None, gt=0)
    quiet: bool = False
    workload: str | None = None
    max_noise_from_specs: bool = True


class RankedProduct(StrictModel):
    product: ProductReference
    score: Decimal
    reasons: list[str] = Field(default_factory=list, max_length=4)


class RankedProducts(StrictModel):
    items: list[RankedProduct] = Field(default_factory=list, max_length=12)


# ── Builds ───────────────────────────────────────────────────────────────────


class BuildDraftInput(StrictModel):
    """Client-supplied current draft snapshot (ids only; server recomputes)."""

    slots: dict[Slot, int | None] = Field(default_factory=dict)
    editing_build_id: int | None = Field(default=None, ge=1)
    # Stable client-side draft identity and monotonic revision. Two distinct
    # unsaved drafts may hold identical products; these values keep them apart.
    draft_id: str | None = Field(default=None, max_length=64)
    revision: int | None = Field(default=None, ge=0)


class ComponentRequirements(StrictModel):
    """Bounded component request used by Builder / Catalog tools."""

    slot: Slot | None = None
    category_slug: str | None = Field(default=None, max_length=64)
    budget_rub: Decimal | None = Field(default=None, gt=0)
    purpose: str | None = Field(default=None, max_length=200)
    limit: int = Field(default=6, ge=1, le=12)
    in_stock_only: bool = True


class BuildSlots(StrictModel):
    cpu: int | None = None
    mobo: int | None = None
    gpu: int | None = None
    ram: int | None = None
    storage: int | None = None
    psu: int | None = None
    case: int | None = None
    cooling: int | None = None

    def as_dict(self) -> dict[str, int | None]:
        return {slot: getattr(self, slot) for slot in VALID_SLOTS}


class BuildSnapshot(StrictModel):
    slots: BuildSlots = Field(default_factory=BuildSlots)
    baseline_signature: str
    editing_build_id: int | None = None
    owner_scope: str = "guest"
    source: Literal["current_draft", "saved_build", "proposed"] = "current_draft"
    # Slots whose client-supplied product id could not be resolved in the catalog.
    # The raw id stays in `slots` so an unverifiable id is never silently treated
    # as an empty slot (which would turn a data error into a removal).
    invalid_slots: list[Slot] = Field(default_factory=list, max_length=8)
    draft_id: str | None = None
    draft_revision: int | None = None


class CompatibilityItem(StrictModel):
    check: str
    slot: str | None = None
    product_id: int | None = None
    product_name: str | None = None
    status: CompatibilityOverall
    message: str | None = None
    # Structured reason code; customer-visible wording is localized on the client.
    code: str | None = Field(default=None, max_length=64)
    details: list[dict[str, str | None]] = Field(default_factory=list, max_length=8)


class CompatibilityReport(StrictModel):
    overall_status: CompatibilityOverall
    items: list[CompatibilityItem] = Field(default_factory=list, max_length=64)
    checked_product_ids: list[int] = Field(default_factory=list, max_length=8)
    source: Literal["backend"] = "backend"
    # Whether a real backend check ran, and whether it covered all eight slots.
    checked: bool = True
    complete: bool = False
    missing_slots: list[Slot] = Field(default_factory=list, max_length=8)


class ProposedSlot(StrictModel):
    slot: Slot
    # The id is authoritative even when presentation metadata is unavailable; a
    # null product with a non-null id must never be interpreted as an empty slot.
    product_id: int | None = None
    product: ProductReference | None = None

    @model_validator(mode="after")
    def _consistent_product_id(self) -> ProposedSlot:
        if self.product is not None:
            if (
                self.product_id is not None
                and self.product_id != self.product.product_id
            ):
                raise ValueError("product_id does not match product.product_id")
            self.product_id = self.product.product_id
        if self.product_id is not None and self.product_id <= 0:
            raise ValueError("product_id must be positive")
        return self


class BuildProposal(StrictModel):
    proposal_id: str
    title: str
    reason: str
    items: list[ProposedSlot] = Field(default_factory=list, max_length=8)
    missing_slots: list[Slot] = Field(default_factory=list, max_length=8)
    total_price_rub: Decimal
    compatibility: CompatibilityReport | None = None
    baseline_signature: str
    apply_mode: ApplyMode
    editing_build_id: int | None = None
    # Authoritative hard maximum (RUB) the proposal was built and validated
    # against; `None` when the customer stated no explicit maximum. Carried to
    # the pre-application validation so an over-budget selection can never be
    # applied under the original constraint.
    budget_max_rub: Decimal | None = None
    # Deterministic authorization bound to this proposal: only these slots may
    # change, and only when removals were explicitly authorized.
    operation: AuthorizedOperation = "review"
    allowed_slots: list[Slot] = Field(default_factory=list, max_length=8)
    removal_allowed: bool = False
    draft_id: str | None = None
    draft_revision: int | None = None


class BuildChange(StrictModel):
    slot: Slot
    operation: ChangeOperation
    old_product_id: int | None = None
    new_product_id: int | None = None
    old_product: ProductReference | None = None
    new_product: ProductReference | None = None
    reason: str = ""


class BuildChangeSet(StrictModel):
    proposal_id: str
    title: str
    reason: str
    baseline_signature: str
    changes: list[BuildChange] = Field(default_factory=list, max_length=8)
    total_before: Decimal | None = None
    total_after: Decimal | None = None
    compatibility: CompatibilityReport | None = None
    reversal_of: str | None = None
    apply_mode: ApplyMode = "review_replacements"
    budget_max_rub: Decimal | None = None
    # Dedicated unchanged outcome: a non-null change set with no changes is never
    # an actionable modification.
    outcome: Literal["changes", "unchanged"] = "changes"
    unchanged_message: str | None = None
    operation: AuthorizedOperation = "review"
    allowed_slots: list[Slot] = Field(default_factory=list, max_length=8)
    removal_allowed: bool = False
    draft_id: str | None = None
    draft_revision: int | None = None


class BuildReview(StrictModel):
    snapshot: BuildSnapshot
    compatibility: CompatibilityReport
    missing_slots: list[Slot] = Field(default_factory=list, max_length=8)
    issues: list[str] = Field(default_factory=list, max_length=8)
    suggestions: list[str] = Field(default_factory=list, max_length=6)


# ── Value ────────────────────────────────────────────────────────────────────


class PriceEntry(StrictModel):
    product_id: int
    name: str
    price_rub: Decimal
    availability: Availability = "unknown"


class PriceComparison(StrictModel):
    entries: list[PriceEntry] = Field(default_factory=list, max_length=12)
    cheapest_product_id: int | None = None
    most_expensive_product_id: int | None = None
    spread_rub: Decimal | None = None
    spread_percent: Decimal | None = None
    notes: list[str] = Field(default_factory=list, max_length=4)


class ValueCriteria(StrictModel):
    priority: Literal["price", "balance", "specs"] = "balance"
    budget_rub: Decimal | None = Field(default=None, gt=0)
    required_specs: list[str] = Field(default_factory=list, max_length=6)


class ProductComparison(StrictModel):
    items: list[ProductReference] = Field(default_factory=list, max_length=6)
    comparison: PriceComparison
    summary: list[str] = Field(default_factory=list, max_length=6)


class BuildPriceComparison(StrictModel):
    total_a: Decimal
    total_b: Decimal
    delta_rub: Decimal
    shared_product_ids: list[int] = Field(default_factory=list, max_length=8)
    unique_to_a: list[int] = Field(default_factory=list, max_length=8)
    unique_to_b: list[int] = Field(default_factory=list, max_length=8)


class MoneyDelta(StrictModel):
    before_rub: Decimal
    after_rub: Decimal
    delta_rub: Decimal
    direction: Literal["increase", "decrease", "unchanged"]
    percent_change: Decimal | None = None


class BudgetAssessment(StrictModel):
    budget_rub: Decimal
    total_rub: Decimal
    remaining_rub: Decimal
    within_budget: bool
    over_budget_by_rub: Decimal
    items: list[PriceEntry] = Field(default_factory=list, max_length=8)


class BudgetOption(StrictModel):
    slot: str | None = None
    selected: list[ProposedSlot] = Field(default_factory=list, max_length=8)
    total_price_rub: Decimal
    remaining_rub: Decimal
    within_budget: bool
    notes: list[str] = Field(default_factory=list, max_length=4)


class BudgetOptions(StrictModel):
    budget_rub: Decimal
    minimal_feasible: BudgetOption | None = None
    recommended: BudgetOption | None = None
    options: list[BudgetOption] = Field(default_factory=list, max_length=4)


class ValueEvidenceItem(StrictModel):
    product_id: int
    product_name: str
    price_rub: Decimal
    characteristic_code: str | None = None
    characteristic_name: str | None = None
    amount: Decimal | None = None
    measure: Literal["price_per_unit"] | None = None
    price_per_unit: Decimal | None = None
    evidence: Literal["stored_specification", "derived_arithmetic", "unknown"] = (
        "unknown"
    )
    note: str | None = None


class ValueEvidence(StrictModel):
    items: list[ValueEvidenceItem] = Field(default_factory=list, max_length=8)
    ranking: list[int] = Field(default_factory=list, max_length=8)
    limitations: list[str] = Field(default_factory=list, max_length=4)


class UpgradeAssessment(StrictModel):
    delta: MoneyDelta
    changed_slots: list[Slot] = Field(default_factory=list, max_length=8)
    constraints_met: bool | None = None
    notes: list[str] = Field(default_factory=list, max_length=6)


class TradeoffSummary(StrictModel):
    facts: list[str] = Field(default_factory=list, max_length=8)
    unknowns: list[str] = Field(default_factory=list, max_length=8)
    recommendations: list[str] = Field(default_factory=list, max_length=6)


# ── Orchestration / API ──────────────────────────────────────────────────────


class AssistantBlock(StrictModel):
    kind: BlockKind
    text: str | None = None
    products: list[ProductReference] = Field(default_factory=list, max_length=12)
    build_proposal: BuildProposal | None = None
    build_changeset: BuildChangeSet | None = None
    compatibility_report: CompatibilityReport | None = None


class AgentActivityRecord(StrictModel):
    agent: SpecialistId
    state: Literal["pending", "running", "completed", "failed"]


class AssistantResponse(StrictModel):
    text: str
    blocks: list[AssistantBlock] = Field(default_factory=list, max_length=6)
    referenced_product_ids: list[int] = Field(default_factory=list, max_length=24)
    activity: list[AgentActivityRecord] = Field(default_factory=list, max_length=8)
    status: Literal["ok", "partial", "error"] = "ok"


class ChatRequestContext(StrictModel):
    """Server-built request context; never constructed from model output."""

    locale: Literal["ru", "en"] = "ru"
    thread_id: str = Field(min_length=1, max_length=128)
    run_id: str = Field(min_length=1, max_length=128)
    user_id: int | None = None
    owner_scope: str = "guest"
    draft: BuildDraftInput | None = None
    message: str = Field(default="", max_length=4000)
    has_image_attachment: bool = False
    # Deterministically parsed explicit customer maximum budget (RUB), never
    # taken from model text. `hard_total_budget_rub` is the same maximum when it
    # constrains the complete configuration (no single component named).
    hard_budget_rub: Decimal | None = None
    hard_total_budget_rub: Decimal | None = None
    # Server-verified conversational context and deterministic authorization.
    conversation: ConversationContext | None = None
    resolved_reference: ResolvedReference | None = None
    operation_directive: StructuredOperation | None = None
    authorized_operation: AuthorizedOperation = "general"
    authorized_slots: list[Slot] = Field(default_factory=list, max_length=8)
    removal_allowed: bool = False
    explicit_rollback: bool = False
    clarification_required: str | None = Field(default=None, max_length=300)


class ConversationContext(StrictModel):
    """Bounded structured conversational context forwarded by the client.

    Every product id is re-verified against the catalog server-side and never
    trusted as an instruction. It only carries identities, never model text.
    """

    offered_product_ids: list[int] = Field(default_factory=list, max_length=12)
    selected_product_id: int | None = None
    pending_proposal_id: str | None = Field(default=None, max_length=128)
    pending_operation: AuthorizedOperation = "general"
    pending_allowed_slots: list[Slot] = Field(default_factory=list, max_length=8)
    pending_removal_allowed: bool = False
    applied: bool = False
    last_total_rub: Decimal | None = Field(default=None, ge=0)


class ResolvedReference(StrictModel):
    """Deterministic result of resolving a contextual product reference."""

    status: Literal["resolved", "ambiguous", "none"] = "none"
    product_id: int | None = None
    slot: Slot | None = None
    candidates: list[int] = Field(default_factory=list, max_length=6)
    product_name: str | None = None


class ForwardedProps(StrictModel):
    """Bounded client context carried in AG-UI `forwardedProps`."""

    locale: Literal["ru", "en"] = "ru"
    draft: BuildDraftInput | None = None
    previous_snapshot: BuildDraftInput | None = None
    # Expected post-application state of the draft the previous snapshot belongs
    # to; a rollback is valid only while the draft still equals this state.
    previous_snapshot_post: BuildDraftInput | None = None
    conversation: ConversationContext | None = None
    has_image_attachment: bool = False


class IntentDecision(StrictModel):
    intent: IntentKind
    plan: list[SpecialistId] = Field(default_factory=list, max_length=3)
    needs_authentication: bool = False
    confidence: Literal["high", "medium", "low"] = "medium"


class StoreFact(StrictModel):
    code: str
    text: str
    verified: Literal[True] = True


class StoreFacts(StrictModel):
    topic: str
    facts: list[StoreFact] = Field(default_factory=list, max_length=8)
    known: bool = False
    error: ToolError | None = None


class ProductCharacteristicValue(StrictModel):
    """One stored product characteristic with native value and display string.

    Presentation metadata for the configurator is derived from these verified
    catalog rows, never inferred from product names or model output.
    """

    code: str
    name: str
    data_type: str = "string"
    editor: str | None = None
    unit: str | None = None
    # Native stored value (number, boolean, string, list or dimensions).
    value: Any = None
    display_value: str = ""
    options: list[dict[str, Any]] = Field(default_factory=list)
    show_in_short: bool = False
    show_in_details: bool = False


class ValidatedProductDetail(StrictModel):
    """Complete validated catalog record for one approved selection."""

    product_id: int = Field(gt=0)
    slug: str
    name: str
    category_slug: str
    category_name: str | None = None
    product_type_name: str | None = None
    manufacturer_name: str | None = None
    image_url: str
    price_rub: Decimal
    short_specs: list[str] = Field(default_factory=list, max_length=6)
    is_active: bool
    availability: Availability
    stock_quantity: int | None = None
    product_url: str
    characteristics: list[ProductCharacteristicValue] = Field(
        default_factory=list, max_length=60
    )


class StructuredOperation(StrictModel):
    """Structured interpretation of the customer's requested operation.

    The backend retains final authority over ownership, slots, product ids,
    baseline and permitted operations; this record documents what the customer
    asked for and whether it authorizes a mutation.
    """

    intent: Literal[
        "general",
        "review",
        "new_build",
        "modify_slots",
        "rollback",
    ] = "general"
    action: Literal["none", "install", "replace", "remove", "rollback", "build"] = (
        "none"
    )
    slot: Slot | None = None
    source_product_id: int | None = None
    target_product_id: int | None = None
    offered_candidates: list[int] = Field(default_factory=list, max_length=6)
    explicit_removal: bool = False
    explicit_rollback: bool = False
    quoted: bool = False
    negated: bool = False
    hypothetical: bool = False
    question: bool = False
    ambiguity: bool = False
    clarification_required: str | None = Field(default=None, max_length=300)
    authorization_effect: Literal["none", "authorized", "clarification"] = "none"


class ProposalValidationRequest(StrictModel):
    """Final proposed selection to validate before applying in the configurator.

    `operation`, `allowed_slots`, `removal_allowed`, `baseline_signature` and
    `proposal_id` from the client are untrusted claims: the server retrieves the
    registered proposal by id and derives every permitted effect from it.
    """

    items: list[BuildItemRef] = Field(min_length=1, max_length=8)
    baseline_signature: str | None = Field(default=None, max_length=200)
    current_signature: str | None = Field(default=None, max_length=200)
    proposal_id: str | None = Field(default=None, max_length=128)
    expected_total_rub: Decimal | None = Field(default=None, ge=0)
    # Hard customer maximum the proposal was created under, if any.
    max_total_rub: Decimal | None = Field(default=None, ge=0)
    run_id: str | None = Field(default=None, max_length=128)
    draft_id: str | None = Field(default=None, max_length=64)
    draft_revision: int | None = Field(default=None, ge=0)
    editing_build_id: int | None = Field(default=None, ge=1)
    operation: AuthorizedOperation = "general"
    allowed_slots: list[Slot] = Field(default_factory=list, max_length=8)
    removal_allowed: bool = False


class ProposalValidationResponse(StrictModel):
    valid: bool
    code: ValidationErrorCode = "ok"
    stage: str = Field(default="ok", max_length=32)
    affected_slots: list[Slot] = Field(default_factory=list, max_length=8)
    reasons: list[str] = Field(default_factory=list, max_length=12)
    slots: BuildSlots = Field(default_factory=BuildSlots)
    signature: str
    total_price_rub: Decimal
    compatibility: CompatibilityReport
    products: list[ProductReference] = Field(default_factory=list, max_length=8)
    # Complete validated catalog records (with structured characteristics) for
    # the approved selection, applied atomically without extra HTTP requests.
    product_details: list[ValidatedProductDetail] = Field(
        default_factory=list, max_length=8
    )
    stale: bool = False
    price_changed: bool = False
    # Opaque token of this exact validated snapshot; the client returns it when
    # it reports the actually applied configuration.
    confirmation_token: str | None = Field(default=None, max_length=128)


class ProposalAppliedRequest(StrictModel):
    """Client report that a validated proposal was applied in the configurator."""

    proposal_id: str = Field(min_length=1, max_length=128)
    confirmation_token: str | None = Field(default=None, max_length=128)
    draft_id: str | None = Field(default=None, max_length=64)
    draft_revision: int | None = Field(default=None, ge=0)
    signature: str | None = Field(default=None, max_length=200)


class ProposalAppliedResponse(StrictModel):
    applied: bool
    code: str | None = Field(default=None, max_length=64)
    total_price_rub: Decimal | None = None
    confirmation_token: str | None = Field(default=None, max_length=128)


class BuildItemRef(StrictModel):
    slot: Slot
    product_id: int = Field(gt=0)


# ── Agent tool task / result models ─────────────────────────────────────────


class SlotProductId(StrictModel):
    slot: Slot
    product_id: int = Field(gt=0)


class CatalogTask(StrictModel):
    """Bounded request to the Catalog specialist.

    `product_ids` / `reference_source` carry explicit verified product
    references (current draft, last proposal, offered alternatives, saved build
    or explicit ids) so a known complete build is retrieved deterministically in
    one bounded batch lookup instead of a model/tool-call loop.
    """

    goal: str = Field(max_length=400)
    query: str | None = Field(default=None, max_length=120)
    category_slug: str | None = Field(default=None, max_length=64)
    max_price_rub: Decimal | None = Field(default=None, gt=0)
    limit: int = Field(default=6, ge=1, le=12)
    product_ids: list[int] = Field(default_factory=list, max_length=12)
    reference_source: Literal[
        "auto",
        "explicit",
        "current_draft",
        "last_proposal",
        "previous_configuration",
        "offered_alternatives",
        "saved_build",
    ] = "auto"
    saved_build_id: int | None = Field(default=None, ge=1)


class BuilderTask(StrictModel):
    goal: str = Field(max_length=400)
    action: Literal[
        "new_build",
        "review_current",
        "review_saved",
        "upgrade_current",
        "upgrade_saved",
        "rollback",
    ] = "review_current"
    budget_rub: Decimal | None = Field(default=None, gt=0)
    purpose: str | None = Field(default=None, max_length=200)
    saved_build_id: int | None = Field(default=None, ge=1)


class ValueTask(StrictModel):
    goal: str = Field(max_length=400)
    action: Literal[
        "prices", "compare_products", "compare_configurations", "budget"
    ] = "prices"
    product_ids: list[int] = Field(default_factory=list, max_length=8)
    budget_rub: Decimal | None = Field(default=None, gt=0)


class CatalogResult(StrictModel):
    agent: Literal["catalog"] = "catalog"
    invoked: bool = True
    status: ResultStatus = "success"
    products: list[ProductReference] = Field(default_factory=list, max_length=12)
    notes: list[str] = Field(default_factory=list, max_length=6)
    error: ToolError | None = None
    # Verified provenance of the returned products (never model-authored).
    reference_source: (
        Literal[
            "search",
            "explicit_ids",
            "current_draft",
            "last_proposal",
            "previous_configuration",
            "offered_alternatives",
            "saved_build",
            "visual_search",
        ]
        | None
    ) = None
    exact_matches: list[int] = Field(default_factory=list, max_length=12)
    similar_matches: list[int] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def _honest_status(self) -> CatalogResult:
        if self.error is not None and self.status == "success":
            self.status = "partial" if self.products else "failed"
        if (
            self.invoked
            and self.error is None
            and self.status == "success"
            and not self.products
            and not self.notes
        ):
            raise ValueError("CatalogResult cannot be an empty success")
        return self


class VisualRecognition(StrictModel):
    """Structured, observable-only reading of a customer component photograph."""

    recognizable: bool = False
    component_category: str | None = Field(default=None, max_length=80)
    category_slug: str | None = Field(default=None, max_length=40)
    manufacturer: str | None = Field(default=None, max_length=80)
    model: str | None = Field(default=None, max_length=120)
    confident_observations: list[str] = Field(default_factory=list, max_length=8)
    uncertain_observations: list[str] = Field(default_factory=list, max_length=8)
    search_terms: list[str] = Field(default_factory=list, max_length=4)
    confidence: Literal["high", "medium", "low"] = "low"
    explanation: str | None = Field(default=None, max_length=400)


class VisualCandidateVerdict(StrictModel):
    """One bounded visual comparison verdict for a verified candidate id."""

    product_id: int = Field(gt=0)
    match: Literal["exact", "similar", "unrelated"] = "unrelated"
    similarity_notes: list[str] = Field(default_factory=list, max_length=4)
    differences: list[str] = Field(default_factory=list, max_length=4)


class VisualComparisonResult(StrictModel):
    """Model answer of the single bounded candidate comparison request."""

    verdicts: list[VisualCandidateVerdict] = Field(default_factory=list, max_length=12)
    explanation: str | None = Field(default=None, max_length=400)


class VisualSearchSummary(StrictModel):
    """Recorded outcome of one bounded visual search operation."""

    recognized: bool = False
    candidates_considered: int = 0
    exact_ids: list[int] = Field(default_factory=list, max_length=12)
    similar_ids: list[int] = Field(default_factory=list, max_length=12)
    stage: Literal[
        "ok", "recognition_failed", "no_candidates", "comparison_failed", "timeout"
    ] = "ok"
    notes: list[str] = Field(default_factory=list, max_length=6)


class ProductDetailsResult(StrictModel):
    product: ProductReference | None = None
    specs: list[SpecEvidence] = Field(default_factory=list, max_length=30)
    error: ToolError | None = None


class ProductIdentityResult(StrictModel):
    found: bool = False
    product: ProductReference | None = None
    error: ToolError | None = None


class ProductImagesResult(StrictModel):
    images: ProductImages | None = None
    error: ToolError | None = None


class AvailabilityResult(StrictModel):
    product_id: int
    is_active: bool | None = None
    availability: Availability = "unknown"
    stock_quantity: int | None = None
    error: ToolError | None = None


class OwnedBuildSummary(StrictModel):
    build_id: int
    name: str
    description: str = ""
    version: int
    item_count: int
    updated_at: str | None = None


class OwnedBuildList(StrictModel):
    builds: list[OwnedBuildSummary] = Field(default_factory=list, max_length=5)
    error: ToolError | None = None


class SnapshotResult(StrictModel):
    snapshot: BuildSnapshot | None = None
    error: ToolError | None = None


class SavedBuildResult(StrictModel):
    snapshot: BuildSnapshot | None = None
    error: ToolError | None = None


class CompatibilityToolResult(StrictModel):
    report: CompatibilityReport | None = None
    error: ToolError | None = None


class ProposalToolResult(StrictModel):
    build_proposal: BuildProposal | None = None
    notes: list[str] = Field(default_factory=list, max_length=4)
    unchanged: bool = False
    unchanged_message: str | None = None
    error: ToolError | None = None


class ChangesetToolResult(StrictModel):
    build_changeset: BuildChangeSet | None = None
    notes: list[str] = Field(default_factory=list, max_length=4)
    unchanged: bool = False
    unchanged_message: str | None = None
    error: ToolError | None = None


class ReviewToolResult(StrictModel):
    review: BuildReview | None = None
    error: ToolError | None = None


class BuilderResult(StrictModel):
    agent: Literal["builder"] = "builder"
    invoked: bool = True
    status: ResultStatus = "success"
    build_proposal: BuildProposal | None = None
    build_changeset: BuildChangeSet | None = None
    build_review: BuildReview | None = None
    compatibility: CompatibilityReport | None = None
    snapshot: BuildSnapshot | None = None
    saved_builds: list[OwnedBuildSummary] = Field(default_factory=list, max_length=5)
    notes: list[str] = Field(default_factory=list, max_length=6)
    # Dedicated unchanged outcome: no actionable modification exists.
    unchanged: bool = False
    unchanged_message: str | None = None
    error: ToolError | None = None

    def has_payload(self) -> bool:
        return any(
            (
                self.build_proposal is not None,
                self.build_changeset is not None,
                self.build_review is not None,
                self.compatibility is not None,
                self.snapshot is not None,
                bool(self.saved_builds),
            )
        )

    @model_validator(mode="after")
    def _honest_status(self) -> BuilderResult:
        if self.error is not None and self.status == "success":
            # A later failure never erases a validated payload: that is a partial result.
            self.status = "partial" if self.has_payload() else "failed"
        # An empty BuilderResult is never a successful execution. A justified
        # clarification / no-change answer must be declared explicitly with
        # `notes`, otherwise the contract rejects it.
        if (
            self.invoked
            and self.error is None
            and self.status == "success"
            and not self.has_payload()
            and not self.notes
        ):
            raise ValueError(
                "BuilderResult cannot be an empty success: a payload, "
                "explicit notes or a non-success status is required"
            )
        return self


class PriceSnapshot(StrictModel):
    prices: list[PriceEntry] = Field(default_factory=list, max_length=12)
    error: ToolError | None = None


class ProductComparisonResult(StrictModel):
    comparison: ProductComparison | None = None
    error: ToolError | None = None


class BuildPriceComparisonResult(StrictModel):
    comparison: BuildPriceComparison | None = None
    error: ToolError | None = None


class BudgetAssessmentResult(StrictModel):
    assessment: BudgetAssessment | None = None
    error: ToolError | None = None


class ValueResult(StrictModel):
    agent: Literal["value"] = "value"
    invoked: bool = True
    status: ResultStatus = "success"
    price_snapshot: PriceSnapshot | None = None
    product_comparison: ProductComparison | None = None
    build_price_comparison: BuildPriceComparison | None = None
    money_delta: MoneyDelta | None = None
    budget_assessment: BudgetAssessment | None = None
    notes: list[str] = Field(default_factory=list, max_length=6)
    error: ToolError | None = None

    @model_validator(mode="after")
    def _honest_status(self) -> ValueResult:
        has_payload = any(
            (
                self.price_snapshot is not None,
                self.product_comparison is not None,
                self.build_price_comparison is not None,
                self.money_delta is not None,
                self.budget_assessment is not None,
            )
        )
        if self.error is not None and self.status == "success":
            self.status = "partial" if has_payload else "failed"
        if (
            self.invoked
            and self.error is None
            and self.status == "success"
            and not has_payload
            and not self.notes
        ):
            raise ValueError("ValueResult cannot be an empty success")
        return self


# Rebuild ProposalValidationRequest now that BuildItemRef exists.
ProposalValidationRequest.model_rebuild()
# ChatRequestContext references ConversationContext/ResolvedReference declared below it.
ChatRequestContext.model_rebuild()


def slots_signature(slots: Mapping[str, int | None] | BuildSlots) -> str:
    """Stable draft signature shared with the configurator store."""
    values = slots.as_dict() if isinstance(slots, BuildSlots) else slots
    return "|".join(
        f"{slot}:{values.get(slot) if values.get(slot) is not None else '-'}"
        for slot in VALID_SLOTS
    )


def availability_of(*, is_active: bool, stock_quantity: int | None) -> Availability:
    if not is_active:
        return "out_of_stock"
    if stock_quantity is None:
        return "unknown"
    return "in_stock" if stock_quantity > 0 else "out_of_stock"
