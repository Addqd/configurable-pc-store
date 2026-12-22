"""`product-search` — bounded real catalog search (read-only)."""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Any

from app.ai.uxo.schemas import (
    CatalogSearchFilters,
    ProductPage,
    ProductReference,
    availability_of,
)
from app.schemas.catalog import ProductDetailOut, ProductSummaryOut
from app.services import catalog as catalog_service

_SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")

# Catalog category slugs grouped by the existing eight builder slots.
SLOT_CATEGORY_SLUGS: dict[str, tuple[str, ...]] = {
    "cpu": ("cpu",),
    "mobo": ("mobo",),
    "gpu": ("gpu",),
    "ram": ("ram",),
    "storage": ("storage", "hdd"),
    "psu": ("psu",),
    "case": ("case",),
    "cooling": ("cooling",),
}


def _short_specs(detail: ProductDetailOut) -> list[str]:
    rows = [
        row
        for row in detail.characteristics
        if row.show_in_short and row.display_value.strip()
    ]
    if not rows:
        rows = [row for row in detail.characteristics if row.display_value.strip()]
    return [row.display_value.strip() for row in rows[:4]]


def to_product_reference(detail: ProductDetailOut) -> ProductReference:
    """Map a real catalog detail record to the compact card DTO."""
    return ProductReference(
        product_id=detail.id,
        slug=detail.slug,
        name=detail.name,
        category_slug=detail.category.slug,
        category_name=detail.category.name,
        product_type_name=detail.product_type.name,
        manufacturer_name=detail.manufacturer.name,
        image_url=detail.cover_image_url,
        price_rub=detail.price,
        short_specs=_short_specs(detail),
        is_active=detail.is_active,
        availability=availability_of(
            is_active=detail.is_active, stock_quantity=detail.stock_quantity
        ),
        stock_quantity=detail.stock_quantity,
        product_url=f"/products/{detail.slug}",
    )


def reference_from_summary(summary: ProductSummaryOut) -> ProductReference:
    """Map a summary row (no stock field) without inventing availability."""
    return ProductReference(
        product_id=summary.id,
        slug=summary.slug,
        name=summary.name,
        category_slug=summary.category.slug,
        category_name=summary.category.name,
        product_type_name=summary.product_type.name,
        manufacturer_name=summary.manufacturer.name,
        image_url=summary.cover_image_url,
        price_rub=summary.price,
        short_specs=[
            row.display_value.strip()
            for row in summary.short_characteristics
            if row.display_value.strip()
        ][:4],
        is_active=summary.is_active,
        availability="out_of_stock" if not summary.is_active else "unknown",
        product_url=f"/products/{summary.slug}",
    )


def fetch_references(
    db: Any, product_ids: Sequence[int], *, include_inactive: bool = False
) -> dict[int, ProductReference]:
    """Batch-read products as validated references (active-only by default)."""
    if include_inactive:
        details = catalog_service.get_products_by_ids(
            db, list(product_ids), include_inactive=True
        )
    else:
        details = catalog_service.get_active_products_by_ids(db, list(product_ids))
    return {pid: to_product_reference(detail) for pid, detail in details.items()}


def search_catalog(filters: CatalogSearchFilters, deps: Any) -> ProductPage:
    """Run one bounded catalog query. Never returns fabricated or inactive items."""
    category = filters.category_slug
    if category is not None and not _SLUG.match(category):
        return ProductPage(
            items=[],
            total=0,
            page=1,
            page_size=filters.limit,
            category_slug=None,
            notes=["Invalid category filter"],
        )
    if (
        filters.min_price_rub is not None
        and filters.max_price_rub is not None
        and filters.min_price_rub > filters.max_price_rub
    ):
        return ProductPage(
            items=[],
            total=0,
            page=1,
            page_size=filters.limit,
            category_slug=category,
            notes=["Minimum price exceeds maximum price"],
        )
    if filters.manufacturer_slug is not None and not _SLUG.match(
        filters.manufacturer_slug
    ):
        return ProductPage(
            items=[],
            total=0,
            page=1,
            page_size=filters.limit,
            category_slug=category,
            notes=["Invalid manufacturer filter"],
        )

    sort_map = {
        "relevance": "newest",
        "price_asc": "price_asc",
        "price_desc": "price_desc",
        "newest": "newest",
    }
    query = (filters.query or "").strip() or None
    fetch_size = min(
        48,
        max(
            filters.limit, filters.limit * 3 if filters.in_stock_only else filters.limit
        ),
    )
    list_fn = getattr(deps, "list_products", None) or catalog_service.list_products
    page = list_fn(
        deps.db,
        page=1,
        page_size=fetch_size,
        categories=[category] if category else None,
        manufacturers=[filters.manufacturer_slug]
        if filters.manufacturer_slug
        else None,
        sort=sort_map[filters.sort],
        q=query,
    )
    ordered_ids = [item.id for item in page.items]
    details = catalog_service.get_active_products_by_ids(deps.db, ordered_ids)
    items: list[ProductReference] = []
    for pid in ordered_ids:
        detail = details.get(pid)
        if detail is None:
            continue
        if filters.min_price_rub is not None and detail.price < filters.min_price_rub:
            continue
        if filters.max_price_rub is not None and detail.price > filters.max_price_rub:
            continue
        if filters.in_stock_only and (
            not detail.is_active or detail.stock_quantity <= 0
        ):
            continue
        items.append(to_product_reference(detail))
        if len(items) >= filters.limit:
            break

    notes: list[str] = []
    if not items:
        notes.append("No active catalog products match the filters")
    return ProductPage(
        items=items,
        total=page.total,
        page=1,
        page_size=filters.limit,
        category_slug=category,
        notes=notes,
    )
