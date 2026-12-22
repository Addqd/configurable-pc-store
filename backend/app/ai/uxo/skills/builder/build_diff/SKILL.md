---
name: build-diff
owner: builder
script: handler.py
entrypoint: diff_builds
visibility: internal_only
---

# build-diff

**Purpose.** Deterministic eight-slot before/after diff used by upgrades and
rollback.

**When to use.** Whenever two validated snapshots/changesets must be compared.

**When not to use.** To invent a "before" state or to compare free-form text.

**Inputs.** `before: BuildSnapshot`, `after: BuildSnapshot`, optional product
reference maps, ids/title/reason and `reversal_of`.

**Outputs.** `BuildChangeSet` with ordered `BuildChange` rows (slot order:
cpu, mobo, gpu, ram, storage, psu, case, cooling), Decimal totals when all prices
are known, otherwise `None`.

**Algorithm.** Compare the eight slots by product id; classify `add` (none→id),
`remove` (id→none), `replace` (id→other id); skip equal slots; compute totals only
when every selected product's price is known.

**Failure/unknown handling.** Missing prices leave `total_before`/`total_after`
`None` instead of guessing.

**Data provenance.** Snapshots are server-validated; product references come from
the catalog.

**Security/ownership.** Pure function.

**Tests.** `test_skills_builder.py` — no-change diff is empty, add/replace/remove
classification, slot ordering, unknown prices yield None totals.
