---
name: pc-configuration
owner: builder
script: handler.py
entrypoint: construct_build
visibility: internal_only
---

# pc-configuration

**Purpose.** Assemble a typed eight-slot `BuildProposal` from real candidates while
preserving existing selections.

**When to use.** For new build proposals and for deterministic proposal construction
from validated slot ids.

**When not to use.** To claim compatibility (the compatibility skill fills that) or
to mutate the builder store/saved builds.

**Inputs.** `ComponentRequirements`, `candidates: dict[slot, list[ProductReference]]`,
optional baseline `BuildSnapshot`; second entrypoint `build_proposal_from_selection`
takes explicit slot ids + product references.

**Outputs.** `BuildProposal` (eight slots, missing slots, Decimal total,
`baseline_signature`, `apply_mode`, `editing_build_id`, `compatibility=None`).

**Algorithm.** Only the eight approved slots; preserve populated baseline slots;
for each requested/missing slot pick the cheapest active (optionally in-stock)
candidate, preferring affordable ones; compute total with Decimal; derive
`apply_mode`: no existing selections → `fill_empty`, partial mismatch →
`review_replacements`, replacing all populated slots →
`replace_all_with_confirmation`.

**Failure/unknown handling.** Slots without usable candidates stay empty in
`missing_slots`; unknown slot names raise `ValueError`.

**Data provenance.** Real `ProductReference` DTOs; no invented ids or prices.

**Security/ownership.** Proposal-only; never writes; baseline signature is passed
through so the client can detect stale drafts. Actionable proposals/changesets produced by
the Builder agent are registered server-side in the bounded in-memory proposal registry
(opaque id, verified owner, draft identity, authorized operation/slots, exact verified
target product ids, budget and TTL); the validation endpoint derives permitted effects
exclusively from that registered record.

**Tests.** `test_skills_builder.py` — eight unique slots, existing baseline slots
preserved, missing slots reported, Decimal total, apply_mode rules.
