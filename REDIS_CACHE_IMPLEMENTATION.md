# Redis cache subsystem — implementation record

Backend-only Cache-Aside layer for the PC Builder & Store API. Redis is a
non-authoritative accelerator: PostgreSQL remains the source of truth for every
value, and every cached read group falls back to its original query when Redis is
missing, slow or broken.

- Cache backend: the project's own Redis (`redis:8-alpine`, `REDIS_URL`), reached
  through the existing validated settings.
- Client library: the already installed `redis` 8.2.0 (sync + `redis.asyncio`).
- No new dependency, no compose change, no migration, no new table, no frontend
  change, no route/contract change.

## 1. Files

### Added

| File | Responsibility |
|---|---|
| `backend/app/core/cache.py` | Sync + async clients, pooling, timeouts, lifecycle, connectivity check, canonical keys, SHA-256 parameter digest, versioned generations, TTL, atomic conditional publish, corrupt-payload handling, bounded entry size, metrics, shared-snapshot/lease helpers for the currency service |
| `backend/app/services/cache_policy.py` | One explicit policy per cached group (scope, TTL, area number, privacy), key parameter builders, normalisation, cardinality/eligibility guards, and the documented never-cached boundaries |
| `backend/app/services/cache_invalidation.py` | Pending invalidations per SQLAlchemy transaction, commit/rollback/SAVEPOINT handling, generation advancement, and the centralized mutation → cache-group mapping |
| `REDIS_CACHE_IMPLEMENTATION.md` | This document |

### Modified

| File | Change |
|---|---|
| `backend/app/core/config.py` | Added only `redis_url` (env `REDIS_URL`, default `redis://127.0.0.1:6379/0`) |
| `backend/app/main.py` | Lifespan init/close of the cache clients; imports the invalidation hooks |
| `backend/app/schemas/catalog.py` | Added `ProductImagesOut` (cache serialization DTO for the gallery route; not a route `response_model`, so OpenAPI is unchanged) |
| `backend/app/schemas/social.py` | Added `ProfileStatsOut` (counters only) |
| `backend/app/services/catalog.py` | Areas 1, 2, 3, 7, 8, 9 read through the shared cache; definitions come from the read-only cached loader |
| `backend/app/services/spec_service.py` | Added read-only `cached_definitions` / `cached_definitions_for_category` / `cached_options` (area 4); the write path keeps the uncached loaders |
| `backend/app/api/catalog.py` | Area 10 (gallery metadata) |
| `backend/app/api/social.py` | Area 6 (published reviews) |
| `backend/app/services/social_service.py` | Areas 13, 14; review and favorite mutation invalidations |
| `backend/app/api/admin/stats.py` | Area 5 (all four GET handlers) |
| `backend/app/api/admin/products.py` | Area 12 |
| `backend/app/api/admin/events.py` | Area 15 |
| `backend/app/services/currency_rates.py` | Area 11: shared validated snapshot across processes |
| `backend/app/services/product_admin_service.py` | Catalog/spec invalidation on create, update, deactivate |
| `backend/app/services/product_image_service.py` | Gallery invalidation on upload, delete, reorder |
| `backend/app/services/review_admin_service.py` | Review moderation invalidation |
| `backend/app/services/event_service.py` | Audit filter vocabulary invalidation on both audit write paths |
| `backend/app/services/cart_service.py` | Order creation invalidation (analytics + purchaser counter) |
| `backend/app/services/auth_service.py`, `backend/app/services/user_admin_service.py` | User deletion invalidation with pre-cascade product ids |
| `backend/app/api/auth.py` | Display-name change invalidation |
| `backend/tests/conftest.py` | Autouse cache isolation (no test may reach the real Redis) + `fake_redis` fixture |
| `backend/tests/test_admin_contracts.py` | Test double answers the transaction accessors the new hooks read |

### Tests added

`backend/tests/cache_fakes.py`, `test_cache_core.py` (31), `test_cache_policy.py` (20),
`test_cache_invalidation.py` (23), `test_cache_areas.py` (28) and 14 new cases in
`test_currency_rates.py`.

## 2. Shared infrastructure

**Clients.** One sync client for the synchronous FastAPI/DB path and one
`redis.asyncio` client for the currency service, both built lazily from
`settings.redis_url`, both reused for the process lifetime, both closed in the
application lifespan. Pool size 20, `socket_connect_timeout=0.3 s`,
`socket_timeout=0.5 s`, and **redis-py's default 10-attempt retry is disabled**
(`Retry(NoBackoff(), 0)`) so a broken cache costs one bounded attempt, not ten.

**Key layout.**

```
pcbuilder:cache:v1:<scope>:<generation>:<digest>
pcbuilder:cache:v1:user:<user_id>:<scope>:<generation>:<digest>
pcbuilder:cache:v1:gen:<scope>              (public generation)
pcbuilder:cache:v1:gen:user:<user_id>:<scope>   (private generation)
```

- `<digest>` = SHA-256 of `json.dumps(parameters, sort_keys=True, separators=(",", ":"))`.
  Every parameter that can change the response is present; unordered filter
  selections are sorted and de-duplicated because the SQL applies `IN (...)`.
- Private results that are derived from public product rows — favorites pages,
  favorites filter options and the profile counters — additionally carry the
  current **public catalog generation** as `catalog_generation`. Advancing the
  public catalog generation therefore makes every dependent private entry
  unreachable at once, without scanning Redis for account ids and without bumping
  each account's private generation. The generation is read before the loader, so
  a payload loaded before a concurrent commit can only be stored under the older
  generation, which that commit orphans.
- Search terms keep case and inner spacing (PostgreSQL compares them) and are only
  trimmed, which is exactly what the query does. No raw query string, e-mail,
  token or password ever reaches a key.
- Generation tokens are `token_hex(16)`; the generation key TTL is 7 days, longer
  than the longest data TTL (1 hour).

**Read path** (`cache.cached`): bypass or miss → generation read → data read →
Pydantic `validate_json` → loader (only on a real miss) → publish. A payload that
does not validate is a **miss**, deleted and replaced. `None` results (the `None`
behind a 404) are never published, and loader exceptions propagate unchanged, so
error responses cannot be cached.

**Publish is atomic.** A single Lua script re-reads the generation and writes only
while it is still the one the read started under:

```lua
local generation = redis.call('GET', KEYS[1])
if generation == ARGV[1] then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0
```

A read that began before a mutation can therefore never publish its stale result
into the new generation.

**Entry size.** Payloads above `MAX_ENTRY_BYTES` (512 KiB) are served but not
stored.

**Metrics.** Process-local counters per scope: `hits`, `misses`, `writes`,
`bypasses`, `errors`, `corrupt`, `stale_publishes`, `calls`, `latency_seconds`.
Labels are the fixed scope names, so the number of series is bounded. No public API
is added; `cache.metrics.snapshot()` is available for tests and future metrics.

**Invalidation shape.** Generations are advanced, never deleted, and no `KEYS`,
`SCAN`-and-delete, `FLUSHDB` or `FLUSHALL` exists anywhere in the cache layer.

## 3. The 15 areas

| # | Scope | TTL | Key parameters | Notes |
|---|---|---|---|---|
| 1 | `catalog.products` | 60 s | page, page_size, categories, types, manufacturers, colors, sale_only, sort, q | Validated `PaginatedProductsOut`; bypass for page > 200 or a search term > 60 chars |
| 2 | `catalog.filters` | 600 s | categories, types, manufacturers, colors | Context-dependent public filter options |
| 3 | `catalog.product_detail` | 60 s | slug | `ProductDetailOut`; `None` (404) never cached |
| 4 | `spec.definitions`, `spec.options` | 1800 s | category ids / definition ids | **Read-only paths only**; the write path keeps `load_definitions`/`load_options` uncached |
| 5 | `admin.stats` | 60 s | view, page, page_size, q, category, manufacturer, min/max rating, date_from, date_to, sort, status, product_id(s) | Response DTOs only; authorization runs before the lookup |
| 6 | `reviews.public` | 60 s | product_id, page, page_size, sort | Published reviews only; product existence checked live |
| 7 | `catalog.similar` | 300 s | product_id, limit | `None` never cached |
| 8 | `catalog.suggestions` | 20 s | q, limit | Bypass for a term > 40 chars |
| 9 | `catalog.dictionaries` | 3600 s | dictionary, category_slug | categories / types / manufacturers |
| 10 | `catalog.product_images` | 180 s | product_id | Gallery metadata and order, never binaries |
| 11 | `currency.rates` (shared snapshot) | fresh 1 h, retained 24 h | fixed name | Not a response cache; see §6 |
| 12 | `admin.product_options`, `admin.characteristic_definitions` | 1800 s | form / category_id | Admin editor data |
| 13 | `user.favorites`, `user.favorites_filters` | 60 s | page, filters, sort, q / filters + `catalog_generation` | Private: key carries `current_user.id` |
| 14 | `user.profile_stats` | 60 s | `catalog_generation` | Private: counters only (`order_count`, `review_count`, `favorite_count`) |
| 15 | `admin.event_filters` | 300 s | fixed | Distinct audit vocabulary |

## 4. Invalidation and transaction safety

`get_db_session()` commits **after** the route returns, so a returned mutation
function, a successful `flush()` or a released SAVEPOINT proves nothing. Pending
invalidations are attached to the active `SessionTransaction` and settled from
session events:

| Event | Behaviour |
|---|---|
| `after_commit` on a **released SAVEPOINT** | Groups are merged into the enclosing transaction. Nothing is published. |
| `after_commit` on the **outermost** transaction | Groups (deduplicated set union) are published as generation bumps. |
| `after_soft_rollback` (nested) | Only the SAVEPOINT's groups are discarded. |
| `after_soft_rollback` (outer) | Everything is discarded. |
| `after_transaction_end` (abandoned by `close()`) | The transaction's groups are discarded. |

No SQL is executed in these handlers; the Redis work happens after the commit
returned, and each bump is wrapped so an invalidation failure never turns a
committed write into an error. Repeated registrations collapse to one bump, and a
no-op mutation registers nothing.

`product_image_service` keeps its own file bookkeeping on the same events and is
untouched; the two mechanisms are independent and both remain correct.

### Mutation → group mapping (single place: `cache_invalidation`)

| Mutation | Invalidated groups |
|---|---|
| Product create / update | catalog lists, filters, suggestions, similar, product detail, admin stats, spec definitions + options |
| Product deactivate | same as update (no-op when already inactive) |
| Image upload / delete / reorder / full save | product images, product detail, catalog lists, similar, admin stats |
| New characteristic option (during a product write) | spec definitions, spec options, admin definitions, product detail |
| Review create / edit / delete (customer) | public reviews, product detail, catalog lists, admin stats, author profile stats |
| Review moderation / admin create / delete | public reviews, product detail, catalog lists, admin stats, author profile stats |
| Favorite add / remove | owner favorites, owner favorites filters, owner profile stats (no-op add invalidates nothing) |
| Checkout / buy-now | admin stats + purchaser's profile stats only |
| Display-name change | public reviews, catalog lists, own profile stats |
| User self-deletion / admin deletion | own three private scopes, admin stats, and — only when the account really had reviews — public reviews, product detail, catalog lists. Affected product ids are read **before** the cascade. |
| Audit event insertion (success) | admin event filters, inside the caller's SAVEPOINT → merged into the business transaction |
| Audit event insertion (failure, independently committed) | admin event filters, registered on the isolated audit session and published by its own commit |

Private results derived from public product rows follow the public catalog
generation rather than their own per-account generation: any row above that advances
`catalog.products` (product create/update/deactivate, gallery changes, review and
rating changes, display-name changes, user deletion) immediately makes the previous
favorites pages, favorites filter options and profile counters unreachable, while
still leaving every other account's entries untouched. The per-owner invalidations
in the table above keep covering changes that only that owner can cause.

## 5. Non-caching boundaries (unchanged, database-backed)

Authentication, login/logout/refresh, JWT validity, session revocation, account
status and roles, administrator/owner authorization, password changes,
registration, cart mutations, checkout validation, buy-now, current stock and
prices, row locks and idempotency, build-compatibility decisions, saved-build
mutations, personal review editing state, PostgreSQL health checks, image/video
binaries and administrative user-management decisions are never read from Redis.
The role/status dependency still queries PostgreSQL on every request; a cache
lookup happens only after it succeeded.

## 6. Currency rates (area 11)

The existing process-local behaviour is preserved and extended, not replaced:

- The snapshot is still fresh for one hour, still falls back to a stale snapshot on
  provider failure (HTTP 200, `stale: true`), still starts the 60 s failure
  cooldown, and still returns 503 when no validated snapshot exists.
- `GET /api/v1/currency/rates` keeps `Cache-Control: no-store` and its contract.
- Redis now carries the validated snapshot between worker processes:
  `{"rates": {...}, "rate_date": "...", "fetched_at": "<absolute UTC>"}`.
  `RateSnapshot.monotonic_at` is process-local and **never** written to Redis.
- A shared document is re-validated on read; an implausible (future) timestamp or
  any malformed field rejects the whole document.
- A Redis lease (`SET NX EX 30`, released only by its owner through the
  token-checked Lua script) means one worker refreshes while the others reuse the
  result instead of all calling the provider. The 30 s lease deliberately exceeds
  the 15 s provider deadline, the 20 s waiter deadline and the snapshot
  publication, so a holder never loses ownership in the middle of its own fetch.
  `busy` and `unavailable` are distinguished: a busy peer is waited for, an
  unreachable cache never blocks a refresh.
- A worker that finds the lease `busy` does not fail: it re-reads the shared
  snapshot and, when nothing usable is there yet, polls Redis with
  `asyncio.sleep()` (interval 0.25 s) against a monotonic deadline of 20 s. A fresh
  snapshot published by the holder is adopted without a second provider request; an
  expired snapshot is still served with `stale: true`; only after the deadline with
  nothing available does the endpoint answer the established 503. The wait is
  cooperative (the event loop stays free) and an outer cancellation propagates.
- The stale snapshot is retained in Redis for 24 h so other processes can serve it
  with `stale: true` during a provider outage.
- Money calculations are untouched: rates remain presentation-only.

## 7. Failure behaviour and consistency limits

| Situation | Behaviour |
|---|---|
| Redis unreachable / times out | Every cache operation degrades to the original PostgreSQL query; failures are logged at most once per 30 s per operation, without keys or values. SQLAlchemy and business errors are never swallowed. |
| Corrupt or outdated payload | Treated as a miss, deleted, replaced. |
| Generation key evicted (LRU) | A brand-new random token is created; previously cached entries stay unreachable instead of silently becoming current. |
| Redis unavailable exactly during an invalidation | The bump is lost, it is logged, and the entry stays until its TTL expires. **This is the honest limit: PostgreSQL and Redis are not one atomic transaction, so a mutation can be durable while an affected cached entry survives for at most its TTL (60 s – 1 h).** No outbox, queue or second persistence system is introduced. |
| Application startup with Redis down | The app starts normally with a warning; the cache layer is disabled for reads until Redis answers. |

No distributed atomicity, no cross-datastore transaction and no write-behind
queue is claimed or implemented.

## 8. Verification evidence

Backend (`cd backend`, approved commands):

| Command | Result |
|---|---|
| `uv run poe lint` | exit 1 — **5 pre-existing** errors, all in `alembic/versions/*` (unchanged baseline) |
| `uv run poe format-check` | exit 1 — **3 pre-existing** unformatted files, all in `alembic/versions/*` |
| `uv run poe typecheck` | exit 0 — `Success: no issues found in 62 source files` |
| `uv run poe test` | exit 0 — **707 passed, 247 skipped** |

The 247 skips are the PostgreSQL integration tests: `PC_BUILDER_TEST_DATABASE_URL`
is absent and no test database may be created. Those checks are **blocked, not
passed**.

Frontend (`cd frontend`, approved commands; `NODE_ENV` unset for the run):

| Command | Result |
|---|---|
| `npm run lint` | exit 0 (warnings only, all pre-existing) |
| `npm run test:run` | 1562 tests: 1561 passed, 1 failed. The failing test differs between runs (Footer scroll-lock, then AdminProductFormPage recovery), and each failing file passes in isolation (37/37, 32/32) — timing-sensitive under the concurrent CPU load during verification. |
| `npm run build` | exit 0 (`built in 1.13s`) |

Runtime, against the real Redis and the real PostgreSQL (`uv run poe dev`):

- `GET /api/v1/categories`: first call 542 ms, second 21.8 ms; data key present with
  `ttl=3600`, decreasing to `3599` after the second call.
- **HIT proof:** a marked payload written directly into the data key was served by
  the API (`marker_served=True`); after deleting the key the real payload returned
  and the key was repopulated.
- Keys and TTLs observed for areas 1, 2, 3, 6, 7, 8, 9, 10 and 4
  (`catalog.products` 59 s, `catalog.filters` 600 s, `catalog.product_detail` 60 s,
  `catalog.product_images` 180 s, `catalog.similar` 300 s,
  `catalog.suggestions` 20 s, `catalog.dictionaries` 3600 s,
  `reviews.public` 52 s, `spec.definitions` ~1792 s) plus 9 generation keys with
  `ttl≈604800`.
- Area 11: two requests returned the same `fetched_at`, `Cache-Control: no-store`,
  `stale: false`, and one `pcbuilder:cache:v1:currency.rates` key with `ttl=86400`.
- Cached and freshly computed search-suggestion responses are byte-identical
  (no payload distortion).

Browser (`pi-frontend-check`, desktop 1280×800, real data): home page, `/catalog`
(51 products), `/catalog?q=rtx 4070` (11 results), product page with gallery and 20
published reviews, search dropdown with real thumbnails, filters drawer — all
rendered correctly. Console: only the pre-existing guest
`POST /api/v1/auth/refresh → 401` probe, no new errors or failed requests.

## 9. Not verified / limitations

- **PostgreSQL integration tests are blocked** (no `PC_BUILDER_TEST_DATABASE_URL`,
  and no test database may be created). The SAVEPOINT/commit hooks are therefore
  proven by unit tests driving the real handlers with a transaction-stack double,
  by `sqlalchemy.event.contains` assertions on the real `Session` class, and by the
  unchanged pre-existing image-service tests — not by a live commit/rollback cycle.
- **Areas 5, 12, 13, 14 and 15 were not exercised against the running server**:
  they require an authenticated administrator or user session, and no account
  login, database seeding or credential inspection was authorized. They are covered
  by DB-free unit tests.
- **End-to-end invalidation was not triggered at runtime** for the same reason (no
  authorized mutation). It is covered by the invalidation unit tests.
- Searching is cached only for bounded terms and pages; a pathological request is
  served uncached by design.
