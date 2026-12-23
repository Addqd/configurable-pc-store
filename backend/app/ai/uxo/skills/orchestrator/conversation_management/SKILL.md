---
name: conversation-management
owner: orchestrator
script: handler.py
entrypoint: prepare_context
visibility: internal_only
---

# conversation-management

**Purpose.** Turn untrusted client history into a bounded, sanitized context that
cannot exceed the model budget or change the verified owner scope.

**When to use.** On every accepted `/api/v1/ai/chat` request before dispatch.

**When not to use.** For persistence — no server-side conversation store is
created; history stays client-scoped.

**Inputs.** Raw `history` list of dicts (`role`, `content`) and the server-built
`ChatRequestContext`.

**Outputs.** `BoundedContext` (sanitized message, capped history turns, locale,
owner scope, dropped count, image flag) and `history_for_model`.

**Algorithm.** Keep only `user`/`assistant` turns with string content; strip control
characters and clip each message to 6000 chars; keep the newest `max_messages`
(default 12); then keep newest turns within the 24000-char total budget. Owner
scope is copied from the server context and never from client data.

**Failure/unknown handling.** Malformed entries are skipped, never raised.
Over-large history is dropped oldest-first and the dropped count is reported.

**Data provenance.** Only text the client sent; no database content.

**Security/ownership.** Treats all text as untrusted data; never transports binary
attachment content to the model and never lets client fields alter `user_id`.

**Tests.** `test_skills_orchestrator.py` — caps message count, sanitizes control
characters, truncates long history, skips malformed roles, preserves server owner.
