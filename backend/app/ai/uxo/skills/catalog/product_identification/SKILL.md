---
name: product-identification
owner: catalog
script: handler.py
entrypoint: resolve_product_identity
visibility: model_tool
---

# product-identification

**Purpose.** Resolve a product slug, explicit numeric id or exact unique name to one
real `ProductReference` for the `identify_product` tool.

**When to use.** When a customer names a specific product or a tool argument is an id,
slug, or product name.

**When not to use.** For fuzzy/ambiguous matching — ambiguous input returns `None`
instead of guessing; compatibility never comes from this skill.

**Inputs.** `query: str` and `deps` (request DB session).

**Outputs.** `ProductReference | None`.

**Algorithm.** Exact slug via `catalog_service.get_product_by_slug`; numeric id via
`get_active_product_by_id`; otherwise bounded search with exact normalized-name
equality (`ё→е`, lowercase, collapsed spaces) and only a single exact match is
accepted. Only active products resolve.

**Failure/unknown handling.** Ambiguous or absent matches return `None`; inactive
products are not returned.

**Data provenance.** Existing read-only catalog service functions.

**Security/ownership.** Public catalog only, bounded search size; no writes.

**Tests.** `test_skills_catalog.py` — slug resolution, id resolution, ambiguous name
returns `None`, unknown id returns `None`.
