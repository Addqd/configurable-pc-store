---
name: build-rollback
owner: builder
script: handler.py
entrypoint: reverse_change_set
visibility: model_tool
---

# build-rollback

**Purpose.** Compute the exact inverse change set from a real, previously applied
configuration snapshot (`propose_rollback` tool).

**When to use.** When the customer asks to return to a previous configuration that
exists in the session's bounded snapshot history.

**When not to use.** To reconstruct history from conversation text; without a
verified prior snapshot no rollback is proposed.

**Inputs.** `validated_previous: BuildSnapshot`, `current: BuildSnapshot`, optional
product references and `reversal_of`.

**Outputs.** `BuildChangeSet` titled "Возврат к предыдущей конфигурации",
`apply_mode="review_replacements"`, only differing slots.

**Algorithm.** Delegate `diff_builds(current, validated_previous)`, attach the
reversal marker and force explicit review mode.

**Failure/unknown handling.** If both snapshots are identical the change set is
empty (nothing to restore); no phantom history is created.

**Data provenance.** Only server/client validated snapshots supplied with the
request.

**Security/ownership.** Proposal-only; snapshot ownership and staleness are enforced
by the client store and the validation endpoint before apply.

**Tests.** `test_skills_builder.py` — exact inverse of a diff, empty when equal,
reversal_of propagated.
