---
name: upgrade-evaluation
owner: value
script: handler.py
entrypoint: evaluate_upgrade
visibility: model_tool
---

# upgrade-evaluation

**Purpose.** Quantify the real price delta of a proposed upgrade and check an
optional budget constraint.

**When to use.** After Builder produces a change set or when comparing two
configurations.

**When not to use.** To claim performance gains; only prices and changed slots are
evaluated.

**Inputs.** `before` (`BuildSnapshot` or `BuildChangeSet`), `after` snapshot (required
for snapshot mode), `prices: dict[product_id, Decimal]`, optional `budget_rub`.

**Outputs.** `UpgradeAssessment` — `MoneyDelta` (before/after/delta/direction/percent),
`changed_slots`, `constraints_met`, notes.

**Algorithm.** Sum selected slot prices in Decimal; compute delta and percent;
compare against `budget_rub` when given; for a change set use its totals or sum
changed ids from the price map.

**Failure/unknown handling.** Missing prices are noted and left out of totals; no
invented prices. An empty change set yields a zero delta.

**Data provenance.** Catalog prices supplied by tools; no conversion.

**Security/ownership.** Pure arithmetic.

**Tests.** `test_skills_value.py` — increase/decrease/unchanged, budget constraint,
change-set mode, missing price note.
