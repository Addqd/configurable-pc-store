"""`product-filtering` — deterministic filtering over verified product references."""

from __future__ import annotations

from app.ai.uxo.schemas import FilterCriteria, ProductReference


def _matches_required_specs(product: ProductReference, required: list[str]) -> bool:
    if not required:
        return True
    haystack = " ".join(
        [
            product.name,
            product.category_name or "",
            product.manufacturer_name or "",
            *product.short_specs,
        ]
    ).lower()
    return all(
        needle.strip().lower() in haystack for needle in required if needle.strip()
    )


def filter_candidates(
    candidates: list[ProductReference], criteria: FilterCriteria
) -> list[ProductReference]:
    """Keep only real, active candidates that satisfy every stated criterion."""
    result: list[ProductReference] = []
    seen: set[int] = set()
    for product in candidates:
        if product.product_id in seen:
            continue
        if not product.is_active:
            continue
        if (
            criteria.category_slugs
            and product.category_slug not in criteria.category_slugs
        ):
            continue
        if (
            criteria.min_price_rub is not None
            and product.price_rub < criteria.min_price_rub
        ):
            continue
        if (
            criteria.max_price_rub is not None
            and product.price_rub > criteria.max_price_rub
        ):
            continue
        if criteria.in_stock_only and product.availability != "in_stock":
            continue
        if criteria.manufacturer_contains:
            manufacturer = (product.manufacturer_name or "").lower()
            if criteria.manufacturer_contains.strip().lower() not in manufacturer:
                continue
        if not _matches_required_specs(product, criteria.required_specs):
            continue
        seen.add(product.product_id)
        result.append(product)
    return result
