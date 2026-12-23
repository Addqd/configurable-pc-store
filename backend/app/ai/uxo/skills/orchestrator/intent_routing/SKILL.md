---
name: intent-routing
owner: orchestrator
script: handler.py
entrypoint: classify_intent
visibility: internal_only
---

# intent-routing

**Purpose.** Deterministically classify a customer message into the approved UXO
intent set and propose which specialists (if any) are justified.

**When to use.** Before a run to produce routing hints and in tests/guardrails for
selective delegation.

**When not to use.** As a replacement for the model's own understanding; it never
calls a specialist, reads the database or answers the user.

**Inputs.** `ChatRequestContext` (`message`, `locale`, `draft`, `owner_scope`).

**Outputs.** `IntentDecision` — `intent`, `plan` (bounded list of `SpecialistId`),
`needs_authentication`, `confidence`.

**Algorithm.** Lowercase + whitespace-normalized keyword matching (RU and EN), in
priority order: rollback → saved-build review (requires auth) → store info →
current-build upgrade → comparison/price → new build → product search → general.
The plan table is explicit: general/store_info → `[]`; product search → `[catalog]`;
new build → `[catalog, builder]`; review → `[builder]`; comparison → `[catalog, value]`.

**Failure/unknown handling.** Empty or unrecognized text returns `general` with an
empty plan and `confidence="low"`. No exception is raised for unknown input.

**Data provenance.** No catalog, price, stock or compatibility data is produced.

**Security/ownership.** Pure function of the message; never trusts an owner or
build id and never performs I/O.

**Mandatory responsibilities (application rule).** `app.ai.routing.plan_required_execution`
turns this hint into mandatory specialist execution: product discovery, single product
price and technical comparison require Catalog (technical comparison is not financial);
price comparison/difference requires deterministic Value arithmetic over verified
identities and prices; premium justification, budget optimization and upgrade savings
require the real Value agent; build creation/upgrade requires Builder; compatibility
checks require Builder. Interpreted operations record action, slot, source product, target
product, quoted/negated/hypothetical/question flags and ambiguity; questions, negations,
quoted examples and hypotheticals never authorize a mutation.

**Tests.** `backend/tests/ai/test_skills_orchestrator.py` — general question has an
empty plan, product search only catalog, build plan, saved review requires auth,
rollback plan, unknown text falls back to general.
