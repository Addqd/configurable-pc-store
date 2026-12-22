---
name: compatibility-analysis
owner: builder
script: handler.py
entrypoint: check_build_selection
visibility: model_tool
---

# compatibility-analysis

**Purpose.** Expose the existing backend compatibility engine as a typed
`CompatibilityReport` for the `check_compatibility` tool.

**When to use.** Whenever a selection's compatibility is requested or a proposal is
created.

**When not to use.** To judge compatibility from model knowledge; the model must
never override the service verdict.

**Inputs.** `selection_ids: dict[slot, product_id]` and `deps` with the DB session.

**Outputs.** `CompatibilityReport` (`overall_status` compatible/incompatible/unknown,
per-check items with evidence details, `checked_product_ids`, `source="backend"`).

**Algorithm.** Validate slot names against the eight approved slots and positive
ids; call `compatibility.check_selections(db, selection)`; map every row verbatim:
slot checks (`slot_*`) carry product/slot identity, rule checks carry the rule code,
evidence rows keep `code`, `name`, `display_value`, `unit`.

**Failure/unknown handling.** Unknown slots/invalid ids raise `ValueError` (mapped
to a typed validation error by the tool). Missing technical characteristics stay
`unknown` exactly as the engine returns them.

**Data provenance.** `backend/app/services/compatibility.py` is the sole source.

**Security/ownership.** Read-only; no product mutations; no ownership data needed.

**Tests.** `test_skills_builder.py` — compatibility report maps statuses/evidence
via injected checker, validation rejects unknown slots and non-positive ids.
