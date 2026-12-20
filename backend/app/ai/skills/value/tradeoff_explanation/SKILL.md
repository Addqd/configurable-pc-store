---
name: tradeoff-explanation
owner: value
script: handler.py
entrypoint: summarize_tradeoffs
visibility: internal_only
---

# tradeoff-explanation

**Purpose.** Convert value evidence into a deterministic fact/unknown summary that
keeps measured evidence separate from qualitative judgement.

**When to use.** When the Value agent explains trade-offs or the UI needs structured
explanations.

**When not to use.** To quantify performance without evidence.

**Inputs.** `ValueEvidence` and optional `priorities: list[str]`.

**Outputs.** `TradeoffSummary` — `facts`, `unknowns`, `recommendations` (bounded).

**Algorithm.** Emit a fact for each item with a price-per-unit ratio; emit an
unknown for items without numeric evidence; append limitations; rank-based
recommendation text adapts to a price priority vs balance.

**Failure/unknown handling.** No numeric evidence yields only unknowns and an
explicit "insufficient stored numeric characteristics" note.

**Data provenance.** Derived from `ValueEvidence` only.

**Security/ownership.** Pure text formatting from structured data.

**Tests.** `test_skills_value.py` — facts/unknowns split, price priority wording,
empty evidence produces unknowns.
