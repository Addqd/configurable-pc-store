---
name: specification-analysis
owner: catalog
script: handler.py
entrypoint: extract_verified_specs
visibility: model_tool
---

# specification-analysis

**Purpose.** Extract stored, structured product characteristics as verified
evidence for the `get_product_details` tool.

**When to use.** When explaining a product's technical properties or supplying
specs to Builder/Value.

**When not to use.** For marketing descriptions, product names or guesses;
`description` text is never parsed as specification certainty.

**Inputs.** A `ProductDetailOut` (or any object exposing `characteristics` rows).

**Outputs.** `list[SpecEvidence]` — `code`, `name`, `value`, `display_value`, `unit`,
`data_type`, `verified=true`.

**Algorithm.** Iterate the normalized characteristic rows, skip empty codes/names
and duplicates, trim the server `display_value`, stringify native `value` when
present, keep `None` when absent.

**Failure/unknown handling.** Missing values stay `None`; no defaults are imputed.

**Data provenance.** Normalized `characteristics` / `product_characteristics` tables
serialized by the catalog service.

**Security/ownership.** Read-only data transformation.

**Tests.** `test_skills_catalog.py` — extracts rows, dedupes codes, missing value is
`None`, never reads `description`.
