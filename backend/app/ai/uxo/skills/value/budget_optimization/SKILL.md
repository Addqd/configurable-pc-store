---
name: budget-optimization
owner: value
script: handler.py
entrypoint: optimize_within_budget
visibility: model_tool
---

# budget-optimization

**Purpose.** Deterministically find feasible selections within a budget using only
active, in-stock products.

**When to use.** "Собери в бюджет", budget headroom checks, `evaluate_budget`.

**When not to use.** To include unavailable/invalid products or to promise
performance.

**Inputs.** `candidates` (per-slot mapping or flat list of `ProductReference`) and
`budget: Decimal`.

**Outputs.** `BudgetOptions` — minimal feasible option, recommended option using the
remaining budget, up to 4 options, Decimal totals/remaining, `within_budget`.

**Algorithm.** Per slot keep active in-stock items, sort by price; minimal option
picks the cheapest per slot; recommended greedily applies the cheapest affordable
upgrade per slot while the remaining budget allows (one upgrade per slot). Flat
lists use cheapest/top-within-budget options.

**Failure/unknown handling.** No usable candidates yields `None` options; options
over budget carry `within_budget=false` instead of being hidden.

**Data provenance.** Verified product references and real prices only.

**Security/ownership.** Pure arithmetic; proposal-only.

**Tests.** `test_skills_value.py` — within/over budget, in-stock filtering, Decimal
totals, no candidates, one upgrade per slot.
