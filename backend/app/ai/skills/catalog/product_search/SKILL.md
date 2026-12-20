---
name: product-search
owner: catalog
script: handler.py
entrypoint: search_catalog
visibility: model_tool
---

# product-search

**Purpose.** Bounded read-only catalog search returning real products with cover
images, prices and availability for the `search_products` tool.

**When to use.** Whenever verified live products are needed: search by query,
category slug, manufacturer, price range, stock.

**When not to use.** For compatibility verdicts or price arithmetic — other skills
own those; never for inactive products.

**Inputs.** `CatalogSearchFilters` (`query`, `category_slug`, `manufacturer_slug`,
`max_price_rub`, `min_price_rub`, `in_stock_only`, `limit` 1..12, `sort`) and `deps`
with the request DB session.

**Outputs.** `ProductPage` with up to `limit` `ProductReference` items, total,
page/size and explanatory notes.

**Algorithm.** Validate slugs and price bounds; call existing
`catalog_service.list_products` (bounded page size, active-only query); bulk-load
details with `catalog_service.get_active_products_by_ids`; apply min/max price and
in-stock filters; map to `ProductReference` (placeholder/cover rule comes from the
service; `availability` derived from `is_active` + `stock_quantity`).

**Failure/unknown handling.** Invalid filters return an empty page with a note; no
result yields `items=[]` and "No active catalog products match the filters".
Summary rows without stock never claim `in_stock`.

**Data provenance.** 100% backend catalog records via existing service functions.

**Security/ownership.** Read-only, bounded limit/query; no writes, no SQL from the
model, no access to private data.

**Tests.** `backend/tests/ai/test_skills_catalog.py` — mapping, availability,
invalid slug rejected, price/stock filters applied, limit respected.
