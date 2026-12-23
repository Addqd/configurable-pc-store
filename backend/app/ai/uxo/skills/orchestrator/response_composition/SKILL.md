---
name: response-composition
owner: orchestrator
script: handler.py
entrypoint: compose_response
visibility: internal_only
---

# response-composition

**Purpose.** Deterministically assemble a typed `AssistantResponse` from specialist
results: ordered blocks, de-duplicated products, bounded references.

**When to use.** When composing a response from structured specialist outputs in
tests or internal orchestration helpers.

**When not to use.** To manufacture activity or to attach blocks that no specialist
produced.

**Inputs.** Final answer text and a list of specialist result objects (each may
carry `products`, `build_proposal`, `build_changeset`, `compatibility`).

**Outputs.** `AssistantResponse` with `blocks` (`build_proposal`, `build_changeset`,
`products`, `compatibility_report`), `referenced_product_ids`, `status`.

**Algorithm.** Take the first proposal / changeset, collect up to 8 unique products
by `product_id`, add a standalone compatibility block only when no build blocks
exist, bound `referenced_product_ids` to 24 and blocks to 6. Empty results yield a
text-only response.

**Failure/unknown handling.** Unknown/None fields are ignored; empty text with no
blocks yields `status="partial"`. Never inserts placeholder products.

**Data provenance.** Only validated DTOs received from specialists.

**Security/ownership.** Does not expose activity unless real; never includes errors,
stack traces or secrets in blocks.

**Tests.** `test_skills_orchestrator.py` — text-only response has no blocks, product
dedup/cap, proposal ordering, compatibility block condition.
