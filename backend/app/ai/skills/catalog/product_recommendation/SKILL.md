---
name: product-recommendation
owner: catalog
script: handler.py
entrypoint: rank_candidates
visibility: internal_only
---

# product-recommendation

**Purpose.** Produce a reproducible ranking of verified candidates with explainable
reason codes for the Catalog agent.

**When to use.** To order a shortlist for a customer request (budget, category,
preferred specs).

**When not to use.** To invent performance scores or FPS; ranking uses only real
price, availability and stored short specifications.

**Inputs.** `products: list[ProductReference]`, `RecommendationRequirements`
(`budget_rub`, `category_slug`, `in_stock_only`, `preferred_specs`).

**Outputs.** `RankedProducts` (score, product, reason codes, max 12).

**Algorithm.** Deterministic score: +40 matching category (mismatch filtered out),
+20 in stock, −15 out of stock, +25 within budget, penalty for over-budget,
+5 per matched preferred spec, minus a tiny price term; sort by score desc, then
price asc, then product_id.

**Failure/unknown handling.** Empty input returns an empty ranking; unknown stock is
not rewarded; `in_stock_only` drops non-`in_stock` items.

**Data provenance.** Verified `ProductReference` DTOs from the catalog only.

**Security/ownership.** Pure function, no I/O.

**Tests.** `test_skills_catalog.py` — budget preference, stock promotion, category
filter, deterministic tie-break, no invented specs.
