"""Typed contracts of the BAO (administrator assistant) domain.

Every tool argument and every recorded result is a strict Pydantic model: unknown
fields are rejected, money stays `Decimal`, and dates are plain calendar days
(`date_from`/`date_to` inclusive). Nothing here can write to the database: the
only write paths live in `app.ai.bao.execution` and are called exclusively from
the protected administrative HTTP endpoints.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

# ── Envelopes ────────────────────────────────────────────────────────────────

ToolStatus = Literal[
    "ok",
    "partial",
    "empty",
    "needs_choice",
    "needs_input",
    "unchanged",
    "forbidden",
    "unavailable",
    "conflict",
]

# Opaque server-side key of a registered result. It never proves rights by itself:
# every resolution re-checks the verified owner of the current request.
Ref = Annotated[
    str, Field(min_length=6, max_length=96, pattern=r"^ref_[A-Za-z0-9_-]+$")
]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Evidence(StrictModel):
    """Where a verified value came from and when it was read."""

    source: str
    at: datetime
    detail: str | None = None


class ToolResult[T](StrictModel):
    """Single envelope of every BAO tool answer."""

    status: ToolStatus
    data: T | None = None
    refs: list[Ref] = Field(default_factory=list)
    evidence: list[Evidence] = Field(default_factory=list)
    applied_filters: dict[str, Any] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)
    next_page: int | None = None


# ── Tasks ────────────────────────────────────────────────────────────────────

SearchKind = Literal["products", "product", "reviews", "users", "events", "image"]
AnalysisKind = Literal[
    "overview", "periods", "performance", "prices", "assortment", "reviews", "report"
]
EditKind = Literal["product", "bulk", "review", "gallery"]
AuditKind = Literal[
    "low_stock",
    "low_sales",
    "missing_images",
    "missing_description",
    "missing_characteristics",
]
ReviewGrouping = Literal["theme", "rating", "product", "unanswered"]


class SearchTask(StrictModel):
    kind: SearchKind
    goal: str = Field(default="", max_length=600)
    query: str | None = Field(default=None, max_length=200)
    product_ids: list[int] = Field(default_factory=list, max_length=50)
    review_id: int | None = None
    user_lookup: str | None = Field(default=None, max_length=120)
    image_ref: Ref | None = None


class AnalysisTask(StrictModel):
    kind: AnalysisKind
    goal: str = Field(default="", max_length=600)
    audit_kind: AuditKind | None = None
    grouping: ReviewGrouping | None = None


class EditIntent(StrictModel):
    kind: EditKind
    goal: str = Field(default="", max_length=600)
    mode: Literal["create", "update"] | None = None


# ── Periods, scopes, filters ─────────────────────────────────────────────────

Grain = Literal["day", "month", "year"]
SalesMetric = Literal["revenue", "completed_orders", "sold_units"]
ProductMetric = Literal["revenue", "sold_units", "review_count", "average_rating"]
PriceBasis = Literal["current", "realized_average"]
ReviewStatusFilter = Literal["all", "published", "unpublished"]
ReviewSourceFilter = Literal["all", "user", "admin"]
ProductStatusFilter = Literal["all", "active", "inactive"]


class Period(StrictModel):
    """Calendar interval, both days inclusive."""

    date_from: date
    date_to: date

    @model_validator(mode="after")
    def _ordered(self) -> Period:
        if self.date_to < self.date_from:
            raise ValueError("date_to must not be earlier than date_from")
        return self

    @property
    def days(self) -> int:
        return (self.date_to - self.date_from).days + 1


class Page(StrictModel):
    page: int = Field(default=1, ge=1, le=10_000)
    page_size: int = Field(default=20, ge=1, le=50)


class ProductScope(StrictModel):
    """Explicitly selected, verified product ids; never an empty wildcard."""

    product_ids: list[int] = Field(min_length=1, max_length=50)


class Scope(StrictModel):
    kind: Literal["store", "products"] = "store"
    product_ids: list[int] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _consistent(self) -> Scope:
        if self.kind == "products" and not self.product_ids:
            raise ValueError("product scope requires a non-empty product_ids list")
        if self.kind == "store":
            self.product_ids = []
        return self

    @property
    def ids(self) -> list[int]:
        return list(dict.fromkeys(self.product_ids))


class ProductFilters(StrictModel):
    q: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, max_length=80)
    product_type: str | None = Field(default=None, max_length=80)
    manufacturer: str | None = Field(default=None, max_length=120)
    status: ProductStatusFilter = "all"
    sort: str = "created_desc"


class ReviewFilters(StrictModel):
    product_id: int | None = Field(default=None, gt=0)
    q: str | None = Field(default=None, max_length=200)
    status: ReviewStatusFilter = "all"
    source: ReviewSourceFilter = "all"
    min_rating: int | None = Field(default=None, ge=1, le=5)
    max_rating: int | None = Field(default=None, ge=1, le=5)
    date_from: date | None = None
    date_to: date | None = None
    has_reply: bool | None = None
    sort: str = "displayed_desc"


class EventFilters(StrictModel):
    q: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, max_length=80)
    outcome: str | None = Field(default=None, max_length=40)
    event_type: str | None = Field(default=None, max_length=120)
    actor_user_id: int | None = Field(default=None, gt=0)
    target_type: str | None = Field(default=None, max_length=80)
    target_id: int | None = Field(default=None, gt=0)
    date_from: date | None = None
    date_to: date | None = None


class SearchFilters(StrictModel):
    """The single schema matching the kind of search being performed."""

    kind: Literal["products", "product", "reviews", "users", "events", "image"]
    products: ProductFilters | None = None
    reviews: ReviewFilters | None = None
    events: EventFilters | None = None


class ReportFilters(StrictModel):
    metric: str | None = None
    period: Period | None = None
    baseline: Period | None = None
    granularity: Grain | None = None
    scope: Scope | None = None
    report: str | None = None
    category: str | None = None
    manufacturer: str | None = None
    sort: str | None = None
    threshold: int | None = None
    sections: list[str] = Field(default_factory=list)
    audit_kind: AuditKind | None = None


# ── Products ─────────────────────────────────────────────────────────────────

Availability = Literal["in_stock", "out_of_stock", "unknown"]


class AdminProductCard(StrictModel):
    """Verified, bounded administrative projection of one product."""

    product_id: int
    slug: str
    name: str
    sku: str | None = None
    category_slug: str
    category_name: str
    product_type_name: str
    manufacturer_name: str
    image_url: str
    price_rub: Decimal
    stock_quantity: int
    is_active: bool
    on_sale: bool
    availability: Availability
    short_specs: list[str] = Field(default_factory=list)


class ProductSet(StrictModel):
    items: list[AdminProductCard] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1
    missing_ids: list[int] = Field(default_factory=list)


class AdminProductImage(StrictModel):
    image_id: int
    url: str
    alt_text: str | None = None
    sort_order: int
    is_cover: bool = False


class CharacteristicOption(StrictModel):
    option_id: int | None = None
    value: str
    quantity: int = 1


class ProductCharacteristic(StrictModel):
    code: str
    name: str
    data_type: str
    editor: str | None = None
    unit: str | None = None
    display_value: str
    options: list[CharacteristicOption] = Field(default_factory=list)
    dimensions: list[str] = Field(default_factory=list)
    numeric_value: str | None = None


class ProductDetail(StrictModel):
    product: AdminProductCard
    description: str = ""
    color: str | None = None
    graphics_chip_brand: str | None = None
    listed_at: date
    updated_at: datetime
    average_rating: float = 0.0
    review_count: int = 0
    images: list[AdminProductImage] = Field(default_factory=list)
    characteristics: list[ProductCharacteristic] = Field(default_factory=list)


class ImageMatches(StrictModel):
    """Result of recognising an uploaded photograph against the real catalog."""

    match_kind: Literal["exact", "candidate", "unknown"]
    observed: list[str] = Field(default_factory=list)
    candidates: list[AdminProductCard] = Field(default_factory=list)
    explanation: str = ""


# ── Reviews, users, events ───────────────────────────────────────────────────


class ReviewRow(StrictModel):
    review_id: int
    product_id: int
    product_name: str
    source: str
    reviewer_name: str
    author_name: str | None = None
    rating: int
    body: str
    is_published: bool
    store_reply: str | None = None
    displayed_at: datetime
    updated_at: datetime
    editable_fields: list[str] = Field(default_factory=list)


class ReviewSet(StrictModel):
    items: list[ReviewRow] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1


class UserMatch(StrictModel):
    """Minimal permitted designation of one account; never a contact."""

    user_id: int
    display_name: str
    role: str
    status: str


class UserMatches(StrictModel):
    items: list[UserMatch] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1
    focus_user_id: int | None = None


class EventRow(StrictModel):
    event_id: int
    created_at: datetime
    category: str
    event_type: str
    outcome: str
    actor: str | None = None
    target_type: str | None = None
    target_id: int | None = None
    summary: str = ""


class EventSet(StrictModel):
    items: list[EventRow] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 20
    total_pages: int = 1


# ── Analytics ────────────────────────────────────────────────────────────────


class MetricValue(StrictModel):
    metric: str
    value: Decimal
    unit: Literal["rub", "count", "rating"]


class SeriesPoint(StrictModel):
    bucket: date
    orders_count: int = 0
    units_count: int = 0
    amount: Decimal = Decimal("0.00")


class SalesOverview(StrictModel):
    period: Period
    granularity: Grain
    metrics: list[MetricValue] = Field(default_factory=list)
    series: list[SeriesPoint] = Field(default_factory=list)
    scope: Scope = Field(default_factory=lambda: Scope(kind="store"))
    limitations: list[str] = Field(default_factory=list)


class PeriodComparison(StrictModel):
    metric: str
    unit: Literal["rub", "count", "rating"]
    baseline: Period
    current: Period
    baseline_value: Decimal
    current_value: Decimal
    absolute_change: Decimal
    percent_change: Decimal | None = None
    note: str = ""
    limitations: list[str] = Field(default_factory=list)


class ProductSeries(StrictModel):
    product_id: int
    name: str
    sku: str | None = None
    series: list[SeriesPoint] = Field(default_factory=list)
    totals: list[MetricValue] = Field(default_factory=list)


class ProductPerformance(StrictModel):
    period: Period
    granularity: Grain
    products: list[ProductSeries] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class PriceRow(StrictModel):
    product_id: int
    name: str
    sku: str | None = None
    basis: PriceBasis
    price_rub: Decimal | None = None
    units_sold: int | None = None
    revenue_rub: Decimal | None = None
    note: str = ""


class PriceComparison(StrictModel):
    basis: PriceBasis
    rows: list[PriceRow] = Field(default_factory=list)
    cheapest_product_id: int | None = None
    most_expensive_product_id: int | None = None
    spread_rub: Decimal | None = None
    limitations: list[str] = Field(default_factory=list)


class AssortmentRow(StrictModel):
    product_id: int
    name: str
    sku: str | None = None
    is_active: bool
    price_rub: Decimal
    stock_quantity: int
    sold_units: int | None = None
    revenue_rub: Decimal | None = None
    detail: str = ""


class AssortmentReport(StrictModel):
    kind: AuditKind
    threshold: int | None = None
    period: Period | None = None
    filters: ProductFilters = Field(default_factory=ProductFilters)
    total: int = 0
    rows: list[AssortmentRow] = Field(default_factory=list)
    page: int = 1
    page_size: int = 20
    total_pages: int = 1
    limitations: list[str] = Field(default_factory=list)


class ReviewTheme(StrictModel):
    theme: str
    review_count: int
    review_ids: list[int] = Field(default_factory=list)


class ReviewGroup(StrictModel):
    key: str
    label: str
    count: int


class ReviewAnalysis(StrictModel):
    filters: ReviewFilters = Field(default_factory=ReviewFilters)
    grouping: ReviewGrouping
    total_matched: int = 0
    sample_size: int = 0
    average_rating: float | None = None
    groups: list[ReviewGroup] = Field(default_factory=list)
    themes: list[ReviewTheme] = Field(default_factory=list)
    unreplied_count: int = 0
    limitations: list[str] = Field(default_factory=list)


class ReportSection(StrictModel):
    section: str
    status: Literal["ok", "unavailable"]
    data: dict[str, Any] = Field(default_factory=dict)


class AdminReport(StrictModel):
    scope: Scope
    filters: ReportFilters
    sections: list[ReportSection] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


# ── Editor context and changes ───────────────────────────────────────────────

ProductSection = Literal[
    "identity", "pricing", "stock", "characteristics", "gallery", "publication"
]
EditorSection = Literal[
    "identity",
    "pricing",
    "stock",
    "characteristics",
    "gallery",
    "publication",
    "options",
]


class EditorLimits(StrictModel):
    max_images: int = 10
    max_image_bytes: int = 5 * 1024 * 1024
    allowed_image_types: list[str] = Field(
        default_factory=lambda: ["image/jpeg", "image/png", "image/webp"]
    )
    max_bulk_items: int = 50
    max_numeric_text_length: int = 20


class ProductTypeOption(StrictModel):
    product_type_id: int
    name: str
    slug: str
    category_id: int
    category_name: str
    category_slug: str


class ManufacturerOption(StrictModel):
    manufacturer_id: int
    name: str
    slug: str


class CharacteristicDefinition(StrictModel):
    definition_id: int
    code: str
    name: str
    data_type: str
    editor: str
    unit: str | None = None
    is_required: bool = False
    options: list[str] = Field(default_factory=list)
    limits: dict[str, Any] = Field(default_factory=dict)


class EditorContext(StrictModel):
    product: ProductDetail | None = None
    version: datetime | None = None
    sections: list[EditorSection] = Field(default_factory=list)
    product_types: list[ProductTypeOption] = Field(default_factory=list)
    manufacturers: list[ManufacturerOption] = Field(default_factory=list)
    characteristic_definitions: list[CharacteristicDefinition] = Field(
        default_factory=list
    )
    limits: EditorLimits = Field(default_factory=EditorLimits)


class ProductDelta(StrictModel):
    """Only the fields §7.2 allows. Absent field = untouched, `clear` = explicit empty."""

    name: str | None = None
    sku: str | None = None
    slug: str | None = None
    product_type_id: int | None = Field(default=None, gt=0)
    manufacturer_id: int | None = Field(default=None, gt=0)
    price: Decimal | None = Field(default=None, ge=0)
    stock_quantity: int | None = Field(default=None, ge=0, le=1_000_000)
    on_sale: bool | None = None
    is_active: bool | None = None
    listed_at: date | None = None
    description: str | None = Field(default=None, max_length=20_000)
    color: str | None = Field(default=None, max_length=80)
    graphics_chip_brand: str | None = Field(default=None, max_length=40)
    # `code -> option value(s)`, e.g. {"memory_type": ["DDR5"]}. Quantity uses
    # the `"value x N"` form accepted by the dictionary options.
    characteristics: dict[str, list[str]] | None = None
    clear_characteristics: list[str] = Field(default_factory=list)
    clear_fields: list[str] = Field(default_factory=list)


class ReviewDelta(StrictModel):
    author_name: str | None = None
    rating: int | None = Field(default=None, ge=1, le=5)
    body: str | None = Field(default=None, max_length=5000)
    is_published: bool | None = None
    store_reply: str | None = Field(default=None, max_length=2000)
    clear_store_reply: bool = False
    displayed_at: datetime | None = None


class BulkOperation(StrictModel):
    """One identical, absolute change for a frozen selection of products."""

    field: Literal["price", "stock_quantity", "on_sale", "is_active"]
    op: Literal["set", "increment", "percent"]
    value: Decimal | int | bool

    @model_validator(mode="after")
    def _compatible(self) -> BulkOperation:
        if self.field in ("on_sale", "is_active"):
            if self.op != "set" or not isinstance(self.value, bool):
                raise ValueError("Boolean fields accept only set with a boolean")
        elif self.field == "price":
            if isinstance(self.value, bool) or self.op == "percent" and self.value <= 0:
                raise ValueError("Price operations need a positive number")
        elif isinstance(self.value, bool):
            raise ValueError("Stock operations need a number")
        return self


class ChangeInput(StrictModel):
    kind: EditKind
    product: ProductDelta | None = None
    review: ReviewDelta | None = None
    bulk: BulkOperation | None = None
    photo_refs: list[Ref] = Field(default_factory=list)
    remove_image_ids: list[int] = Field(default_factory=list)


# ── Navigation ───────────────────────────────────────────────────────────────

Destination = Literal[
    "products",
    "user",
    "reviews",
    "events",
    "analytics_chart",
    "analytics_report",
]


class NavigationAction(StrictModel):
    """Closed set of verified destinations; the client builds the URL itself."""

    destination: Destination
    label_key: str
    params: dict[str, Any] = Field(default_factory=dict)
    state: Literal["ready", "unavailable"] = "ready"
    title: str | None = None


# ── Edit results and proposals ───────────────────────────────────────────────

ProposalState = Literal[
    "ready",
    "pending",
    "applied",
    "unchanged",
    "undone",
    "restorable",
    "conflict",
    "partial",
    "expired",
    "discarded",
]


class ProposalChange(StrictModel):
    field: str
    label: str
    before: Any = None
    after: Any = None
    unit: str | None = None


class ProposalTarget(StrictModel):
    kind: Literal["product", "review", "gallery", "bulk"]
    title: str
    product_id: int | None = None
    review_id: int | None = None
    product_ids: list[int] = Field(default_factory=list)


class ProposalView(StrictModel):
    """Safe projection returned to browser and model; full snapshots stay server-side."""

    kind: Literal["proposal"] = "proposal"
    block_id: str
    proposal_id: str
    revision: int
    state: ProposalState
    operation: str
    target: ProposalTarget
    changes: list[ProposalChange] = Field(default_factory=list)
    allowed_actions: list[Literal["apply", "undo", "restore", "discard"]] = Field(
        default_factory=list
    )
    note: str | None = None
    expires_at: datetime | None = None
    result_product_id: int | None = None
    result_review_id: int | None = None
    applied_count: int | None = None
    conflict_count: int | None = None


class EditResult(StrictModel):
    summary: str
    proposal: ProposalView | None = None
    proposal_ref: Ref | None = None
    missing_fields: list[str] = Field(default_factory=list)
    note: str | None = None


class SearchResult(StrictModel):
    kind: SearchKind
    products: ProductSet | None = None
    product: ProductDetail | None = None
    reviews: ReviewSet | None = None
    users: UserMatches | None = None
    events: EventSet | None = None
    image: ImageMatches | None = None
    message: str | None = None


class AnalysisResult(StrictModel):
    kind: AnalysisKind
    overview: SalesOverview | None = None
    comparison: PeriodComparison | None = None
    performance: ProductPerformance | None = None
    prices: PriceComparison | None = None
    assortment: AssortmentReport | None = None
    reviews: ReviewAnalysis | None = None
    report: AdminReport | None = None
    message: str | None = None


# ── HTTP contracts ───────────────────────────────────────────────────────────


class BaoChatContext(StrictModel):
    """Bounded client-supplied context; every id/filter is re-validated server-side."""

    page: str | None = Field(default=None, max_length=120)
    entity_id: int | None = Field(default=None, gt=0)
    selected_product_ids: list[int] = Field(default_factory=list, max_length=50)
    proposals: list[str] = Field(default_factory=list, max_length=20)
    refs: list[Ref] = Field(default_factory=list, max_length=40)
    locale: str | None = Field(default=None, max_length=8)


class ProposalStateRequest(StrictModel):
    proposal_ids: list[str] = Field(default_factory=list, max_length=20)


class ProposalTransitionRequest(StrictModel):
    transition_id: str = Field(min_length=8, max_length=80)
    expected_revision: int = Field(ge=1)


class ProposalDiscardRequest(StrictModel):
    expected_revision: int = Field(ge=1)


class ProposalStateResponse(StrictModel):
    proposals: list[ProposalView] = Field(default_factory=list)


class ProposalTransitionResponse(StrictModel):
    proposal: ProposalView
    duplicate: bool = False
    invalidated: list[str] = Field(default_factory=list)


class ReportProjectionRequest(StrictModel):
    report: str = Field(default="summary", max_length=40)
    scope: Scope = Field(default_factory=lambda: Scope(kind="store"))
    filters: ReportFilters = Field(default_factory=ReportFilters)
    sections: list[str] = Field(default_factory=list, max_length=10)


def availability_of(*, is_active: bool, stock_quantity: int) -> Availability:
    if not is_active:
        return "out_of_stock"
    if stock_quantity <= 0:
        return "out_of_stock"
    return "in_stock"


def _short_specs(detail: Any) -> list[str]:
    specs: list[str] = []
    for item in getattr(detail, "characteristics", []) or []:
        if not getattr(item, "show_in_short", False):
            continue
        display = getattr(item, "display_value", None)
        if display:
            specs.append(str(display))
    return specs[:3]


def card_from_summary(summary: Any) -> AdminProductCard:
    """Verified administrative card from the admin list projection."""
    return AdminProductCard(
        product_id=summary.id,
        slug=summary.slug,
        name=summary.name,
        sku=summary.sku,
        category_slug=summary.category.slug,
        category_name=summary.category.name,
        product_type_name=summary.product_type.name,
        manufacturer_name=summary.manufacturer.name,
        image_url=summary.cover_image_url,
        price_rub=summary.price,
        stock_quantity=summary.stock_quantity,
        is_active=summary.is_active,
        on_sale=summary.on_sale,
        availability=availability_of(
            is_active=summary.is_active, stock_quantity=summary.stock_quantity
        ),
        short_specs=[],
    )


def detail_from_admin(detail: Any) -> ProductDetail:
    """Verified administrative detail from the admin detail projection."""
    card = AdminProductCard(
        product_id=detail.id,
        slug=detail.slug,
        name=detail.name,
        sku=detail.sku,
        category_slug=detail.category.slug,
        category_name=detail.category.name,
        product_type_name=detail.product_type.name,
        manufacturer_name=detail.manufacturer.name,
        image_url=detail.cover_image_url,
        price_rub=detail.price,
        stock_quantity=detail.stock_quantity,
        is_active=detail.is_active,
        on_sale=detail.on_sale,
        availability=availability_of(
            is_active=detail.is_active, stock_quantity=detail.stock_quantity
        ),
        short_specs=_short_specs(detail),
    )
    characteristics = [
        ProductCharacteristic(
            code=item.code,
            name=item.name,
            data_type=item.data_type,
            editor=item.editor,
            unit=item.unit,
            display_value=item.display_value,
            options=[
                CharacteristicOption(
                    option_id=option.option_id,
                    value=option.value,
                    quantity=option.quantity,
                )
                for option in (item.options or [])
            ],
            dimensions=[str(part) for part in item.value]
            if item.editor == "dimensions" and isinstance(item.value, (list, tuple))
            else [],
            numeric_value=str(item.value) if item.editor == "numeric" else None,
        )
        for item in (detail.characteristics or [])
    ]
    images = [
        AdminProductImage(
            image_id=image.id,
            url=image.url,
            alt_text=image.alt_text,
            sort_order=image.sort_order,
            is_cover=image.is_cover,
        )
        for image in sorted(
            detail.images or [], key=lambda row: (row.sort_order, row.id)
        )
    ]
    return ProductDetail(
        product=card,
        description=detail.description,
        color=detail.color,
        graphics_chip_brand=detail.graphics_chip_brand,
        listed_at=detail.listed_at,
        updated_at=detail.updated_at,
        average_rating=float(detail.average_rating or 0.0),
        review_count=int(detail.review_count or 0),
        images=images,
        characteristics=characteristics,
    )


def review_row_from_admin(row: Any) -> ReviewRow:
    """Review row with the actions permitted for its source."""
    if row.source == "admin":
        editable = [
            "author_name",
            "rating",
            "body",
            "is_published",
            "store_reply",
            "displayed_at",
        ]
    else:
        editable = ["is_published", "store_reply", "displayed_at"]
    return ReviewRow(
        review_id=row.id,
        product_id=row.product_id,
        product_name=row.product_name,
        source=row.source,
        reviewer_name=row.reviewer_name,
        author_name=row.author_name,
        rating=row.rating,
        body=row.body,
        is_published=row.is_published,
        store_reply=row.store_reply,
        displayed_at=row.displayed_at,
        updated_at=row.updated_at,
        editable_fields=editable,
    )


def total_pages(total: int, page_size: int) -> int:
    return max(1, (total + page_size - 1) // page_size)
