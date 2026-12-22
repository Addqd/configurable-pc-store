---
name: product-filtering
owner: catalog
script: handler.py
entrypoint: filter_candidates
visibility: internal_only
---

# product-filtering

**Purpose.** Deterministically narrow real product candidates by category, price,
availability, manufacturer and required specifications.

**When to use.** After `search_catalog`, before ranking, inside Catalog workflows and
Builder candidate selection.

**When not to use.** To invent products or to judge compatibility.

**Inputs.** `candidates: list[ProductReference]` and `FilterCriteria`
(`category_slugs`, `min_price_rub`, `max_price_rub`, `in_stock_only`,
`required_specs`, `manufacturer_contains`).

**Outputs.** Filtered, de-duplicated `list[ProductReference]`.

**Algorithm.** Drop duplicates and inactive products; apply category slug, price
bounds, stock (`in_stock` only), manufacturer substring; match every required spec
case-insensitively against name/manufacturer/category/short specs. Order preserved.

**Failure/unknown handling.** Unknown availability is excluded only when
`in_stock_only` is requested; missing manufacturer/specs simply do not match.

**Data provenance.** Operates on already verified `ProductReference` DTOs only.

**Security/ownership.** Pure in-memory function; no I/O.

**Tests.** `test_skills_catalog.py` — price/stock/category/spec filtering, inactive
excluded, duplicates removed, unknown availability behavior.
