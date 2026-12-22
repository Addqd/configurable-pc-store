---
name: agent-coordination
owner: orchestrator
script: handler.py
entrypoint: execute_plan
visibility: internal_only
---

# agent-coordination

**Purpose.** Bounded, loop-free execution of specialist delegations with explicit
budget consumption and sanitized failures.

**When to use.** Inside `delegate_to_catalog/builder/value` tools (budget check) and
when a deterministic plan must be executed in tests or internal workflows.

**When not to use.** For open-ended model loops; each specialist is invoked at most
twice per run and the total count is capped by `RunBudget`.

**Inputs.** `plan: list[SpecialistId]`, mapping of specialist delegates, request
`deps` carrying `RunBudget`.

**Outputs.** `SpecialistResults` (`results`, `errors`, `invoked`).

**Algorithm.** Deduplicate targets, call `ensure_delegation_allowed` (checks elapsed
time, total delegations and loop detection), invoke the delegate (sync or async),
capture errors as type names only, and record which specialists actually ran.

**Failure/unknown handling.** `DelegationBudgetExceeded` is stored in `errors` and
the specialist is skipped; a missing delegate records an error. No fabricated
result is substituted.

**Data provenance.** Delegates return validated DTOs; coordination itself produces
no facts.

**Security/ownership.** Runs with the same request deps and budget; never widens
identity or retries indefinitely.

**Tests.** `test_skills_orchestrator.py` — respects delegation cap, stops loops,
captures delegate failures, reports invoked specialists accurately.
