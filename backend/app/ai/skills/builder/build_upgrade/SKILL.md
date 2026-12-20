---
name: build-upgrade
owner: builder
script: handler.py
entrypoint: propose_upgrades
visibility: model_tool
---

# build-upgrade

**Purpose.** Turn a verified baseline and proposed replacement components into an
explicit, reversible `BuildChangeSet`.

**When to use.** Upgrade proposals for the current draft or an owned saved build.

**When not to use.** To silently replace slots; unchanged slots never appear in the
change set.

**Inputs.** `baseline: BuildSnapshot`, `candidates: dict[slot, ProductReference | None]`
(`None` means remove), optional ids/title/reason.

**Outputs.** `BuildChangeSet` with explicit `add` / `replace` / `remove` operations
and before/after product ids.

**Algorithm.** Copy baseline slots; apply only listed slots; build the after
snapshot; delegate the deterministic eight-slot diff to `build_diff`; attach real
product references for before/after cards.

**Failure/unknown handling.** Unknown slot names raise `ValueError`; a proposal with
no changes yields an empty `changes` list (the caller should not present an empty
proposal).

**Data provenance.** Baseline from validated snapshot/saved build; candidates from
the catalog only.

**Security/ownership.** Proposal-only; never writes to the store or database.

**Tests.** `test_skills_builder.py` — add/replace/remove operations, untouched slots
absent, unknown slot rejected, totals from real prices.
