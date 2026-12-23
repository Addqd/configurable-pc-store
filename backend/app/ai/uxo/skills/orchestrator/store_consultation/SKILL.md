---
name: store-consultation
owner: orchestrator
script: handler.py
entrypoint: get_store_info
visibility: model_tool
---

# store-consultation

**Purpose.** Provide curated, verified facts about PC Builder for
`get_store_info(topic)`.

**When to use.** For questions about the store itself (identity, assortment,
currency, availability, compatibility policy, saved builds, assistant scope).

**When not to use.** For product data, prices, stock or compatibility checks — those
come from backend tools only; and never for warranty/delivery/address claims that
are not in the verified profile.

**Inputs.** `topic: str` (free text, treated as untrusted).

**Outputs.** `list[StoreFact]` — each with `code`, `text`, `verified=true`.

**Algorithm.** Keyword matching (RU/EN) against the curated `STORE_FACTS` table;
empty topic returns all facts; an unknown topic returns `[]` so the model states that
the information is unavailable instead of inventing it.

**Failure/unknown handling.** Unknown topics return an empty list, never a guess.

**Data provenance.** Facts are limited to the project specification and storefront
behaviour (store identity, catalog categories, RUB prices, active/stock semantics,
server compatibility verdicts, five private saved builds).

**Security/ownership.** Read-only curated constants; no database, no secrets, no
external requests.

**Tests.** `test_skills_orchestrator.py` — known topic returns matching verified
facts, unknown topic returns empty, every fact has `verified=True`.
