"""Explicit, code-owned caching policy for every cached read group.

Two questions are answered here and nowhere else:

* **What may be cached, for how long, and under which key parameters.** Every
  response-affecting parameter of a route is listed explicitly, so a parameter
  that is added later cannot silently share a key with an older query.
* **What must never be cached.** Pathological or unbounded request shapes, private
  data without an owner scope, and every non-authoritative decision are excluded
  here rather than being special-cased in the routes.

TTL values are approved starting points, not measured guarantees. Constants live
in code on purpose: none of them is a deployment knob.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final


@dataclass(frozen=True, slots=True)
class CachePolicy:
    """One cached read group: its key scope, TTL and ownership model."""

    #: Scope segment of the key and of the generation key.
    scope: str
    #: Seconds a published entry stays readable.
    ttl: int
    #: Number of the agreed cache area (1-15) this policy implements.
    area: int
    #: `True` when the key must carry the authenticated user id.
    private: bool = False
    #: Short description used by documentation and logs, never by a key.
    summary: str = ""

    def target(self, user_id: int | None = None) -> tuple[str, int | None]:
        """`(scope, user_id)` pair an invalidation advances."""
        return self.scope, (int(user_id) if self.private and user_id else None)


# ── Public catalog ──────────────────────────────────────────────────────────

CATALOG_PRODUCTS: Final = CachePolicy(
    scope="catalog.products",
    ttl=60,
    area=1,
    summary="catalog pages: every filter, search term, sort, sale flag, page",
)
CATALOG_FILTERS: Final = CachePolicy(
    scope="catalog.filters",
    ttl=600,
    area=2,
    summary="context-dependent public catalog filter options",
)
PRODUCT_DETAIL: Final = CachePolicy(
    scope="catalog.product_detail",
    ttl=60,
    area=3,
    summary="validated ProductDetailOut keyed by slug",
)
SPEC_DEFINITIONS: Final = CachePolicy(
    scope="spec.definitions",
    ttl=1800,
    area=4,
    summary="category-scoped characteristic definitions (read-only paths only)",
)
SPEC_OPTIONS: Final = CachePolicy(
    scope="spec.options",
    ttl=1800,
    area=4,
    summary="characteristic dictionary options (read-only paths only)",
)
CATALOG_SIMILAR: Final = CachePolicy(
    scope="catalog.similar",
    ttl=300,
    area=7,
    summary="similar-product summaries of one product id",
)
CATALOG_SUGGESTIONS: Final = CachePolicy(
    scope="catalog.suggestions",
    ttl=20,
    area=8,
    summary="search suggestions for a short, repeated query",
)
CATALOG_DICTIONARIES: Final = CachePolicy(
    scope="catalog.dictionaries",
    ttl=3600,
    area=9,
    summary="public categories, category types and manufacturers",
)
PRODUCT_IMAGES: Final = CachePolicy(
    scope="catalog.product_images",
    ttl=180,
    area=10,
    summary="gallery metadata and ordering (never image binaries)",
)

# ── Reviews, favorites, profile ─────────────────────────────────────────────

REVIEWS_PUBLIC: Final = CachePolicy(
    scope="reviews.public",
    ttl=60,
    area=6,
    summary="published review pages, totals and average rating of one product",
)
USER_FAVORITES: Final = CachePolicy(
    scope="user.favorites",
    ttl=60,
    area=13,
    private=True,
    summary="one account's favorites as catalog products",
)
USER_FAVORITES_FILTERS: Final = CachePolicy(
    scope="user.favorites_filters",
    ttl=60,
    area=13,
    private=True,
    summary="filter options that occur in one account's favorites",
)
USER_PROFILE_STATS: Final = CachePolicy(
    scope="user.profile_stats",
    ttl=60,
    area=14,
    private=True,
    summary="order/review/favorite counters of one account (counters only)",
)

#: Key of the extra cache parameter that binds a private, product-derived result to
#: the public catalog generation it was computed from. A favorite page, its filter
#: options and the favorite counter are all derived from public product rows, so an
#: administrative product change or a published rating change must make the
#: previous private entries unreachable — without scanning Redis for account ids
#: and without bumping every account's private generation individually.
CATALOG_DEPENDENCY_PARAMETER: Final = "catalog_generation"


def with_catalog_dependency(
    parameters: Mapping[str, Any], catalog_generation: str | None
) -> dict[str, Any]:
    """Bind a private cache key to the public catalog generation it derives from.

    The value is opaque and comes from `cache.current_generation()`, so advancing
    the public generation changes every dependent private digest at once. Passing
    `None` (the generation could not be read) is the caller's signal to bypass the
    cache and answer from PostgreSQL.
    """
    return {**parameters, CATALOG_DEPENDENCY_PARAMETER: catalog_generation}


# ── Administration ──────────────────────────────────────────────────────────

ADMIN_STATS: Final = CachePolicy(
    scope="admin.stats",
    ttl=60,
    area=5,
    summary="overview, product analytics, timelines and one product's detail",
)
ADMIN_PRODUCT_OPTIONS: Final = CachePolicy(
    scope="admin.product_options",
    ttl=1800,
    area=12,
    summary="admin product editor form options (categories, types, manufacturers)",
)
ADMIN_DEFINITIONS: Final = CachePolicy(
    scope="admin.characteristic_definitions",
    ttl=1800,
    area=12,
    summary="category-scoped definitions and dictionary for the admin editor",
)
ADMIN_EVENT_FILTERS: Final = CachePolicy(
    scope="admin.event_filters",
    ttl=300,
    area=15,
    summary="distinct audit-event categories, event types and outcomes",
)

# ── Shared snapshots ────────────────────────────────────────────────────────

#: Name of the shared currency-rate snapshot document (area 11). It is not a
#: cached HTTP response: `currency_rates` keeps its own freshness, stale fallback
#: and cooldown rules and only shares the validated snapshot across processes.
CURRENCY_SNAPSHOT_NAME: Final = "currency.rates"
CURRENCY_SNAPSHOT_TTL_SECONDS: Final = 3600
#: A stale snapshot stays readable long enough for other workers to serve it with
#: `stale: true` during a provider outage.
CURRENCY_SNAPSHOT_RETENTION_SECONDS: Final = 24 * 60 * 60

ALL_POLICIES: Final[tuple[CachePolicy, ...]] = (
    CATALOG_PRODUCTS,
    CATALOG_FILTERS,
    PRODUCT_DETAIL,
    SPEC_DEFINITIONS,
    SPEC_OPTIONS,
    CATALOG_SIMILAR,
    CATALOG_SUGGESTIONS,
    CATALOG_DICTIONARIES,
    PRODUCT_IMAGES,
    REVIEWS_PUBLIC,
    USER_FAVORITES,
    USER_FAVORITES_FILTERS,
    USER_PROFILE_STATS,
    ADMIN_STATS,
    ADMIN_PRODUCT_OPTIONS,
    ADMIN_DEFINITIONS,
    ADMIN_EVENT_FILTERS,
)

# ── Cardinality and eligibility guards ──────────────────────────────────────

#: A search term longer than this is not cached: query strings are user generated,
#: so an unbounded length would create unbounded keys.
MAX_SEARCH_QUERY_LENGTH: Final = 60
#: Search suggestions are the highest-cardinality group (20 s TTL); only short,
#: plausibly repeated queries are eligible.
MAX_SUGGESTION_QUERY_LENGTH: Final = 40
#: Deep pagination of a filtered catalog is not worth a key.
MAX_CACHED_PAGE: Final = 200


def normalize_filter_selection(values: Sequence[str] | None) -> list[str] | None:
    """Canonical form of an unordered filter selection.

    Every filter is applied with `IN (...)`, so the order of the values cannot
    change the response: sorting them keeps one key per selection while the
    loader still receives the request's own list. Duplicates are removed for the
    same reason (the SQL predicate is a set membership test).
    """
    if not values:
        return None
    return sorted({str(value) for value in values})


def normalize_search_term(term: str | None) -> str | None:
    """Canonical form of a search term: exactly the trimming the query applies.

    Case and inner spacing are preserved because PostgreSQL compares them
    (`similarity()` is case sensitive), so folding them here would merge requests
    whose results genuinely differ.
    """
    if term is None:
        return None
    return term.strip() or None


def search_eligible(term: str | None, *, limit: int) -> bool:
    """Whether a search request may be cached at all."""
    normalized = normalize_search_term(term)
    return normalized is not None and len(normalized) <= limit


def page_eligible(page: int) -> bool:
    """Deep pages are rare, so they are served from PostgreSQL and not stored."""
    return 1 <= page <= MAX_CACHED_PAGE


def catalog_list_parameters(
    *,
    page: int,
    page_size: int,
    categories: Sequence[str] | None,
    types: Sequence[str] | None,
    manufacturers: Sequence[str] | None,
    colors: Sequence[str] | None,
    sale_only: bool,
    sort: str,
    q: str | None,
) -> dict[str, Any]:
    """Every parameter that can change one catalog page."""
    return {
        "page": page,
        "page_size": page_size,
        "categories": normalize_filter_selection(categories),
        "types": normalize_filter_selection(types),
        "manufacturers": normalize_filter_selection(manufacturers),
        "colors": normalize_filter_selection(colors),
        "sale_only": bool(sale_only),
        "sort": sort,
        "q": normalize_search_term(q),
    }


def catalog_list_eligible(*, page: int, q: str | None) -> bool:
    return page_eligible(page) and (
        q is None or search_eligible(q, limit=MAX_SEARCH_QUERY_LENGTH)
    )


def filter_options_parameters(
    *,
    categories: Sequence[str] | None,
    types: Sequence[str] | None,
    manufacturers: Sequence[str] | None,
    colors: Sequence[str] | None,
) -> dict[str, Any]:
    return {
        "categories": normalize_filter_selection(categories),
        "types": normalize_filter_selection(types),
        "manufacturers": normalize_filter_selection(manufacturers),
        "colors": normalize_filter_selection(colors),
    }


def product_parameters(product_id: int) -> dict[str, Any]:
    return {"product_id": int(product_id)}


def slug_parameters(slug: str) -> dict[str, Any]:
    return {"slug": slug}


def suggestion_parameters(*, q: str, limit: int) -> dict[str, Any]:
    return {"q": normalize_search_term(q), "limit": limit}


def suggestion_eligible(*, q: str) -> bool:
    return search_eligible(q, limit=MAX_SUGGESTION_QUERY_LENGTH)


def reviews_parameters(
    *, product_id: int, page: int, page_size: int, sort: str
) -> dict:
    return {
        "product_id": int(product_id),
        "page": page,
        "page_size": page_size,
        "sort": sort,
    }


def stats_parameters(**values: Any) -> dict[str, Any]:
    """Parameters of one admin analytics request.

    Date ranges, filters, sorting and pagination are part of the key; `None` is
    kept explicit so "no range" never collides with a concrete date.
    """
    return {key: value for key, value in values.items()}


def category_parameters(category_slug: str) -> dict[str, Any]:
    return {"category_slug": category_slug}


def definitions_parameters(category_id: int) -> dict[str, Any]:
    return {"category_id": int(category_id)}


def empty_parameters() -> Mapping[str, Any]:
    return {}


#: Data that must never be cached, whatever the request looks like. Recorded here
#: so the boundary is reviewable in one place instead of being implicit.
NEVER_CACHED: Final[tuple[str, ...]] = (
    "authentication, login/logout/refresh, session revocation, JWT validity",
    "user blocking state, account status and roles (authorization decisions)",
    "password changes, registration results",
    "cart contents and mutations, checkout validation, buy-now processing",
    "current stock, live prices, row locks, idempotency keys, order creation",
    "build compatibility decisions (cart, checkout, saved builds)",
    "saved-build mutations, personal review editing state",
    "PostgreSQL health checks",
    "image/video/file binaries",
    "administrative user-management decisions",
)
