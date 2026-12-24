# Repository Agent Instructions

These instructions apply to work in this repository. Follow the user's
latest explicit request first, then this file, then `.agent/PROJECT.md`.

The current source code, tests, lockfiles, and verified runtime behavior
are the source of truth. This document and `.agent/PROJECT.md` record
durable project rules; they are not proof that a feature, test, or
deployment currently works.

## Required context and task setup

1.  Read the active global agent instructions, this file, and
    `.agent/PROJECT.md` before making changes.
2.  Inspect only the source files, tests, configuration, and reference
    assets relevant to the task. Do not perform broad, unrelated
    repository rewrites.
3.  For a non-trivial implementation task, create or update
    `.agent/TASK.md` before editing. Record the goal, scope, acceptance
    criteria, and required verification. This file is temporary working
    context and must not be committed.
4.  Read the relevant installed agent skills before implementation. Use
    the applicable debugging, code-review, security, testing, and
    verification skills; do not claim a skill was used unless its
    instructions were actually read.
5.  If a library API or version-specific behavior matters, inspect the
    installed version and consult current documentation (Context7 when
    available). Do not invent APIs, CLI flags, or configuration options.
6.  Treat design-reference images as visual references, not as
    implementation code. Inspect the actual image files when a task
    depends on their appearance.

## Scope and implementation discipline

-   Change only what the user requested and what is strictly necessary
    to make that change correct.
-   Do not add features, dependencies, services, abstractions, or
    architectural changes without explicit approval.
-   Do not upgrade packages or regenerate lockfiles as incidental
    cleanup.
-   Do not create database migrations or new ORM models. Prefer changes
    compatible with the existing schema and models. If a task cannot be
    completed safely without a schema change, stop and explain the
    blocker instead of creating one.
-   Do not modify database connection configuration, Docker ports, or
    infrastructure settings without explicit approval.
-   Never open, print, copy, or modify `.env` files, secrets, API keys,
    credentials, or private tokens. Do not expose environment-variable
    values in logs or reports.
-   Do not run destructive database operations, reset databases, or
    apply migrations.
-   If a test explicitly requires a separate test database and its
    required test configuration is unavailable, stop and report that
    fact. Never substitute a development or personal database.
-   Keep temporary files inside the repository. Do not create scratch
    files elsewhere.
-   Use Windows 10 and PowerShell-compatible commands. Do not change
    system settings.
-   The project is desktop-first. Do not make mobile or tablet layout
    changes unless the user explicitly requests them.
-   Write new or revised AI system prompts in English. User-facing
    application text must continue to support the project's Russian and
    English locales.

## Local development and verification

Use the existing project scripts and configured ports:

-   Frontend development server: run `npm run dev` from `frontend/`;
    expected port is `5173`.
-   Backend development server: run `uv run poe dev` from `backend/`;
    expected port is `8000`.
-   Frontend checks: `npm run lint`, `npm run test:run`, and
    `npm run build` from `frontend/`.
-   Backend checks: `uv run poe check` from `backend/` (lint, format
    check, type check, and tests).
-   API client generation: `npm run api:generate` from `frontend/` only
    when the task requires it and the backend OpenAPI endpoint is
    available.

Do not start duplicate development servers. If a required port is
occupied or a server fails to start, stop and report the problem; do not
silently switch ports or interfere with an unrelated process.

Do not edit generated Orval client files by hand. Change the backend
contract or Orval configuration as required, then regenerate the client
through the existing script when authorized.

### Frontend verification

-   For visual changes, inspect the actual rendered application using
    the available browser-checking tools.
-   Capture and inspect a fresh screenshot after each meaningful visual
    change.
-   Verify the relevant interactions, browser console, and requested
    desktop viewport. A successful build or a static DOM snapshot does
    not prove that the UI looks or behaves correctly.
-   Do not change unrelated pages or break established layout behavior
    while fixing one component.

### Backend and API verification

-   Verify relevant HTTP behavior, status codes, response schemas,
    validation, authentication, authorization, and error handling.
-   Check ownership boundaries and transaction behavior for operations
    that change user or store data.
-   Preserve the existing API contract unless the user explicitly
    approves a contract change.
-   Test failure paths as well as successful paths when they are
    relevant.

### Completion standard

Before reporting completion:

1.  Inspect the final contents of every file changed.
2.  Run the relevant checks that are safe and available.
3.  Report exactly what changed and which checks actually ran.
4.  Clearly identify checks that were not run and any remaining
    uncertainty.
5.  Never claim that a test, visual check, server, or deployment
    succeeded without direct evidence.

## AI-agent safety boundaries

-   Preserve server-side authorization. A model's answer, tool
    arguments, UI state, or client-side validation must never be treated
    as authorization.
-   UXO tools must remain read-only or proposal-only. UXO specialists
    must not gain arbitrary database writes, raw SQL, shell access, or
    unrestricted network access.
-   BAO write operations must go through the existing server-side
    proposal and execution flow. Preserve role checks, owner scoping,
    proposal revision checks, current-value reconciliation, and explicit
    administrator confirmation.
-   Do not create an alternate write path around the existing BAO
    execution service.
-   Preserve request budgets, concurrency limits, timeouts, idempotency
    protections, and validation. Do not remove a guard merely to make an
    agent response faster or more permissive.
-   Do not expose internal tool names, raw prompts, credentials, or
    implementation-only details in user-facing chat messages. Show
    meaningful user-facing progress and outcomes instead.

## Product boundaries

Do not reintroduce or independently invent the following:

-   3D, WebGL, or GLB-based PC configuration. The configurator is 2D.
-   Product comparison features, `/compare`, or comparison buttons.
-   A public ready-build catalogue at `/builds`. Public prebuilt PCs are
    ordinary catalogue products. The existing `/builds` page is for the
    signed-in user's private saved builds.
-   A real payment, delivery, or checkout integration. The current order
    flow is demonstrational and does not process real payments.
-   New infrastructure such as RabbitMQ, Elasticsearch, Kubernetes, or a
    public VPS deployment without explicit approval.

PostgreSQL and Redis are already part of the current local Docker
Compose setup. Do not treat Redis as a proposed future addition, and do
not replace or extend the existing infrastructure without approval.

## Git and GitHub restrictions for Pi sessions

When working through Pi, do not run Git or GitHub operations, including
read-only commands or API/MCP calls. This includes status, diff, log,
branch, checkout, commit, push, pull, PR inspection, and repository
mutations. Do not bypass this restriction through shell scripts,
extensions, MCP tools, subagents, or other utilities. The project owner
performs Git and GitHub operations outside Pi.
