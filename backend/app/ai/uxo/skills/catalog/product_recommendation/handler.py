"""`product-recommendation` — deterministic ranking with explainable reasons."""

from __future__ import annotations

from decimal import Decimal

from app.ai.uxo.requirements import capacity_gb_from_values, noise_dba_from_values
from app.ai.uxo.schemas import (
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


def _evidence_values(product: ProductReference) -> list[str]:
    return [product.name, *product.short_specs]


def _quiet_bonus(noise_dba: Decimal) -> Decimal:
    """Higher score for quieter verified values; 19 dBA beats 35 dBA."""
    # Bounded: 0 dBA -> +40, 40 dBA -> 0, more than 40 dBA is negative.
    return Decimal(40) - noise_dba


def rank_candidates(
    products: list[ProductReference], requirements: RecommendationRequirements
) -> RankedProducts:
    """Rank only verifiable candidates; the ordering is fully reproducible.

    Hard constraints from the customer are applied first (budget, minimum
    capacity, maximum noise level) using stored catalog characteristics only —
    an unknown measurement is never treated as a violation. Soft preferences
    (quiet operation, preferred specs, workload tokens) then outweigh price:
    a lower price alone never dominates an explicitly requested technical
    characteristic. Nothing is inferred beyond stored data.
    """
    ranked: list[RankedProduct] = []
    for product in products:
        if not product.is_active:
            continue
        values = _evidence_values(product)
        noise = (
            noise_dba_from_values(values)
            if (requirements.quiet or requirements.max_noise_dba is not None)
            else None
        )
        capacity = (
            capacity_gb_from_values(values) if requirements.min_capacity_gb else None
        )
        score = Decimal(0)
        reasons: list[str] = []

        if requirements.category_slug:
            if product.category_slug == requirements.category_slug:
                score += Decimal(40)
                reasons.append("category_matches")
            else:
                continue

        # ── Hard constraints ────────────────────────────────────────────────
        if requirements.max_noise_dba is not None and noise is not None:
            if noise > requirements.max_noise_dba:
                continue  # verified violation of an explicit limit
            score += Decimal(30)
            reasons.append("noise_within_limit")
        if requirements.min_capacity_gb is not None and capacity is not None:
            if capacity < requirements.min_capacity_gb:
                continue  # verified insufficient capacity
            score += Decimal(30)
            reasons.append("capacity_meets_min")

        # ── Availability ────────────────────────────────────────────────────
        if product.availability == "in_stock":
            score += Decimal(20)
            reasons.append("in_stock")
        elif product.availability == "out_of_stock":
            score -= Decimal(15)
            reasons.append("out_of_stock")

        # ── Budget ──────────────────────────────────────────────────────────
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

        # ── Soft requirement: quiet operation ───────────────────────────────
        if requirements.quiet or requirements.max_noise_dba is not None:
            if noise is not None:
                score += _quiet_bonus(noise)
                reasons.append(
                    "low_noise" if noise <= Decimal(25) else "noise_measured"
                )
            else:
                reasons.append("noise_unknown")

        matches = _spec_matches(product, requirements.preferred_specs)
        if matches:
            score += Decimal(5 * matches)
            reasons.append("spec_matches")

        if requirements.in_stock_only and product.availability != "in_stock":
            continue

        if requirements.min_capacity_gb is not None and capacity is None:
            reasons.append("capacity_unknown")

        # Price is a weak tie-breaker: 100 000 RUB costs only 0.1 points, so it
        # can never outweigh a verified technical characteristic.
        score -= product.price_rub / Decimal(1000000)
        ranked.append(RankedProduct(product=product, score=score, reasons=reasons[:4]))

    ranked.sort(
        key=lambda item: (
            -item.score,
            item.product.price_rub,
            item.product.product_id,
        )
    )
    return RankedProducts(items=ranked[:12])
