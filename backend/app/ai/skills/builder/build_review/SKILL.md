---
name: build-review
owner: builder
script: handler.py
entrypoint: review_build
visibility: model_tool
---

# build-review

**Purpose.** Assess the validated current draft or one owner-scoped saved build and
return a typed `BuildReview` without any writes.

**When to use.** For "что улучшить в сборке", saved-build evaluation and rollback
safety checks.

**When not to use.** For unowned build ids, anonymous saved-build access, or to
modify a build.

**Inputs.** `BuildSnapshot` (validated current draft) or an owned saved build id,
plus `deps` with DB session and verified user.

**Outputs.** `BuildReview` (`snapshot`, `compatibility`, `missing_slots`, `issues`,
`suggestions`).

**Algorithm.** For saved ids: require an authenticated user, load with
`build_service.get_build(db, id, user.id)` (foreign/absent → `LookupError`), map
`SavedBuildItem` rows to eight slots; run compatibility; collect incompatible/
unknown checks, missing slots and unavailable product ids; produce deterministic
suggestions.

**Failure/unknown handling.** Anonymous saved access raises `PermissionError`;
foreign build id raises `LookupError` revealing nothing about existence.

**Data provenance.** Owner-scoped saved-build service + real compatibility checker +
active catalog records.

**Security/ownership.** Ownership is derived from `deps.user` only; never from a
client-supplied user id; read-only.

**Tests.** `test_skills_builder.py` — snapshot review lists missing slots and
issues, anonymous saved review denied, unavailable component detected.
