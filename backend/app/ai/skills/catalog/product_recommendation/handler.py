"""`product-recommendation` — deterministic ranking with explainable reasons."""

from __future__ import annotations

from decimal import Decimal

from app.ai.schemas import (
    ProductReference,
    RankedProduct,
    RankedProducts,
    RecommendationRequirements,
)


def _spec_matches(product: ProductReference, preferred: list[str]) -> int:
    haystack = " ".join([product.name, *product.short_specs]).lower()
    return sum(
        1
        for needle in preferred
        if needle.strip() and needle.strip().lower() in haystack
    )


def rank_candidates(
    products: list[ProductReference], requirements: RecommendationRequirements
) -> RankedProducts:
    """Rank only verifiable candidates; the ordering is fully reproducible.

    Score (higher is better): category match, stock availability, budget fit
    (within budget preferred over any over-budget item), preferred specification
    matches, then the lower real price. Nothing is inferred beyond stored data.
    """
    ranked: list[RankedProduct] = []
    for product in products:
        if not product.is_active:
            continue
        score = Decimal(0)
        reasons: list[str] = []

        if requirements.category_slug:
            if product.category_slug == requirements.category_slug:
                score += Decimal(40)
                reasons.append("category_matches")
            else:
                continue

        if product.availability == "in_stock":
            score += Decimal(20)
            reasons.append("in_stock")
        elif product.availability == "out_of_stock":
            score -= Decimal(15)
            reasons.append("out_of_stock")

        if requirements.budget_rub is not None:
            if product.price_rub <= requirements.budget_rub:
                score += Decimal(25)
                reasons.append("within_budget")
            else:
                over = (
                    product.price_rub - requirements.budget_rub
                ) / requirements.budget_rub
                score -= Decimal(30) + over * Decimal(10)
                reasons.append("over_budget")

        matches = _spec_matches(product, requirements.preferred_specs)
        if matches:
            score += Decimal(5 * matches)
            reasons.append("spec_matches")

        if requirements.in_stock_only and product.availability != "in_stock":
            continue

        # Prefer the lower real price; exact Decimal arithmetic only.
        score -= product.price_rub / Decimal(100000)
        ranked.append(RankedProduct(product=product, score=score, reasons=reasons[:4]))

    ranked.sort(
        key=lambda item: (
            -item.score,
            item.product.price_rub,
            item.product.product_id,
        )
    )
    return RankedProducts(items=ranked[:12])
