"""One shared Redis layer for every server-side cached read group.

The cache is **never** the source of truth. Every operation here is written so a
missing, slow, broken or misconfigured Redis degrades to the original PostgreSQL
result instead of an error, while SQLAlchemy and business errors always propagate
unchanged.

Design notes that the rest of the application depends on:

* Keys are ``pcbuilder:cache:v1:<scope>:<generation>:<digest>`` for public data and
  ``pcbuilder:cache:v1:user:<user_id>:<scope>:<generation>:<digest>`` for private
  data. ``<digest>`` is the SHA-256 of a canonical JSON document built from every
  parameter that can change the response, so two requests share a key only when
  they mean the same thing.
* Invalidations never enumerate or delete data keys. They advance a small
  **generation** token per scope, which makes every entry written under the old
  generation unreachable and lets Redis TTL reclaim it. There is no ``KEYS``,
  ``SCAN``-and-delete, ``FLUSHDB`` or ``FLUSHALL`` anywhere in this module.
* A loader runs *after* the intended generation has been read and publishes with a
  single atomic Lua script that re-checks the generation, so a slow read that
  started before a mutation can never publish its stale result into the new
  generation.
* A generation key that disappeared (LRU eviction, restart) is replaced by a
  fresh random token, never by a reused constant: the previous entries stay
  unreachable instead of silently becoming current again.
* Payloads are JSON produced and validated by Pydantic, so ``Decimal`` prices,
  dates, timestamps, nullability and nested DTOs survive the round trip exactly.
  Live ORM objects and pickles are never stored.

Only connection configuration comes from the validated application settings
(``REDIS_URL``); request-specific timeouts, pool size, TTLs and key shapes are
implementation constants of this module or of ``app.services.cache_policy``.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from hashlib import sha256
from secrets import token_hex
from threading import Lock
from typing import Any, Final, Literal

import redis
import redis.asyncio
from pydantic import BaseModel, TypeAdapter, ValidationError
from redis.asyncio.retry import Retry as AsyncRetry
from redis.backoff import NoBackoff
from redis.exceptions import RedisError
from redis.retry import Retry as SyncRetry

from app.core.security import get_settings

log = logging.getLogger(__name__)

# ---------------------------------------------------------------- constants

KEY_PREFIX: Final = "pcbuilder:cache:v1"

# A generation must outlive every data entry written under it. The longest policy
# TTL is one hour, so one week leaves a wide safety margin while still letting an
# unused scope disappear on its own.
GENERATION_TTL_SECONDS: Final = 7 * 24 * 60 * 60

# Bounded latency: a cache that cannot answer in this budget is simply a miss.
SOCKET_CONNECT_TIMEOUT_SECONDS: Final = 0.3
SOCKET_TIMEOUT_SECONDS: Final = 0.5
MAX_POOL_CONNECTIONS: Final = 20

# One entry never holds more than this many bytes; a bigger result is served
# straight from PostgreSQL and not stored.
MAX_ENTRY_BYTES: Final = 512 * 1024

# Upstream refresh lease of the currency snapshot (see `currency_rates`). It must
# outlive the provider request (`REQUEST_DEADLINE_SECONDS`, 15 s) plus the
# publication of the snapshot, otherwise the holder loses ownership mid-fetch and
# a second worker starts a duplicate upstream request. It must also exceed the
# bounded waiter deadline (`SHARED_REFRESH_MAX_WAIT_SECONDS`, 20 s) so a waiter
# never sees the lease of an active refresh expire underneath it.
SNAPSHOT_LEASE_SECONDS: Final = 30

# Repeated identical failures are logged at most this often.
FAILURE_LOG_INTERVAL_SECONDS: Final = 30.0

# Atomic conditional publish. The generation is re-read and compared inside
# Redis, so the check and the write cannot be split by another transaction.
_PUBLISH_SCRIPT: Final = (
    "local generation = redis.call('GET', KEYS[1]) "
    "if generation == ARGV[1] then "
    "redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]) "
    "return 1 "
    "end "
    "return 0"
)

# Release a lease only when it is still ours, so a lease that expired and was
# re-acquired by another worker is never released by the previous holder.
_RELEASE_LEASE_SCRIPT: Final = (
    "if redis.call('GET', KEYS[1]) == ARGV[1] then "
    "return redis.call('DEL', KEYS[1]) "
    "end "
    "return 0"
)

# Store a shared document only while the caller still owns its refresh lease. The
# comparison and the write happen inside one script, so a worker whose lease
# expired (and was re-acquired by someone else) cannot overwrite the newer owner's
# document, even when its own provider request finishes later.
_WRITE_SNAPSHOT_IF_OWNER_SCRIPT: Final = (
    "if redis.call('GET', KEYS[1]) == ARGV[1] then "
    "redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]) "
    "return 1 "
    "end "
    "return 0"
)

# ------------------------------------------------------------------- metrics


@dataclass
class _ScopeCounters:
    hits: int = 0
    misses: int = 0
    writes: int = 0
    bypasses: int = 0
    errors: int = 0
    corrupt: int = 0
    stale_publishes: int = 0
    latency_seconds: float = 0.0
    calls: int = 0


@dataclass
class _Metrics:
    """Process-local, low-overhead cache counters.

    Labels are the fixed scope names declared in ``cache_policy``, so the number
    of series is bounded by the number of cached read groups. Nothing here is
    exposed as a public API; the snapshot is for tests, logs and future metrics.
    """

    by_scope: dict[str, _ScopeCounters] = field(default_factory=dict)
    _lock: Lock = field(default_factory=Lock, repr=False)

    def record(
        self,
        scope: str,
        outcome: str,
        *,
        latency_seconds: float | None = None,
    ) -> None:
        with self._lock:
            counters = self.by_scope.setdefault(scope, _ScopeCounters())
            counters.calls += 1
            if latency_seconds is not None:
                counters.latency_seconds += latency_seconds
            if outcome == "hit":
                counters.hits += 1
            elif outcome == "miss":
                counters.misses += 1
            elif outcome == "write":
                counters.writes += 1
            elif outcome == "bypass":
                counters.bypasses += 1
            elif outcome == "error":
                counters.errors += 1
            elif outcome == "corrupt":
                counters.corrupt += 1
            elif outcome == "stale_publish":
                counters.stale_publishes += 1

    def snapshot(self) -> dict[str, dict[str, float]]:
        with self._lock:
            return {
                scope: {
                    "hits": float(c.hits),
                    "misses": float(c.misses),
                    "writes": float(c.writes),
                    "bypasses": float(c.bypasses),
                    "errors": float(c.errors),
                    "corrupt": float(c.corrupt),
                    "stale_publishes": float(c.stale_publishes),
                    "calls": float(c.calls),
                    "latency_seconds": round(c.latency_seconds, 6),
                }
                for scope, c in sorted(self.by_scope.items())
            }

    def reset(self) -> None:
        with self._lock:
            self.by_scope.clear()


metrics = _Metrics()

# ------------------------------------------------------------------- clients

_sync_client: redis.Redis | None = None
_async_client: redis.asyncio.Redis | None = None
_last_failure_log: dict[str, float] = {}


def _settings_redis_url() -> str | None:
    """The configured cache address, or ``None`` when it cannot be resolved."""
    try:
        value = (get_settings().redis_url or "").strip()
    except Exception:  # pragma: no cover - settings are validated at import
        log.warning("cache is disabled: settings are unavailable", exc_info=True)
        return None
    return value or None


def _sync_client_options() -> dict[str, Any]:
    return {
        "socket_connect_timeout": SOCKET_CONNECT_TIMEOUT_SECONDS,
        "socket_timeout": SOCKET_TIMEOUT_SECONDS,
        # redis-py 8 retries ten times by default, which would multiply the
        # latency budget of a non-authoritative cache. One attempt is enough.
        "retry": SyncRetry(NoBackoff(), 0),
        "decode_responses": True,
        "max_connections": MAX_POOL_CONNECTIONS,
        "client_name": "pcbuilder-cache",
    }


def _async_client_options() -> dict[str, Any]:
    return {
        "socket_connect_timeout": SOCKET_CONNECT_TIMEOUT_SECONDS,
        "socket_timeout": SOCKET_TIMEOUT_SECONDS,
        "retry": AsyncRetry(NoBackoff(), 0),
        "decode_responses": True,
        "max_connections": MAX_POOL_CONNECTIONS,
        "client_name": "pcbuilder-cache-async",
    }


def get_client() -> redis.Redis | None:
    """The reusable synchronous client, or ``None`` when caching is unavailable."""
    global _sync_client
    if _sync_client is not None:
        return _sync_client
    url = _settings_redis_url()
    if url is None:
        return None
    try:
        _sync_client = redis.Redis.from_url(url, **_sync_client_options())
    except RedisError, ValueError, OSError:
        log.warning("cache is disabled: the Redis client could not be built")
        return None
    return _sync_client


def get_async_client() -> redis.asyncio.Redis | None:
    """The reusable asyncio client used by the currency-rate service."""
    global _async_client
    if _async_client is not None:
        return _async_client
    url = _settings_redis_url()
    if url is None:
        return None
    try:
        _async_client = redis.asyncio.Redis.from_url(url, **_async_client_options())
    except RedisError, ValueError, OSError:
        log.warning("cache is disabled: the async Redis client could not be built")
        return None
    return _async_client


def install_client(client: redis.Redis | None) -> None:
    """Replace the module client (test seam; also used by the lifespan hook)."""
    global _sync_client
    _sync_client = client


def install_async_client(client: redis.asyncio.Redis | None) -> None:
    """Replace the module asyncio client (test seam)."""
    global _async_client
    _async_client = client


def close_client() -> None:
    """Close the synchronous client and drop the pool."""
    global _sync_client
    client, _sync_client = _sync_client, None
    if client is None:
        return
    try:
        client.close()
    except Exception:  # pragma: no cover - shutdown must never raise
        log.debug("cache client close failed", exc_info=True)


async def aclose_async_client() -> None:
    """Close the asyncio client and drop its pool."""
    global _async_client
    client, _async_client = _async_client, None
    if client is None:
        return
    try:
        await client.aclose()
    except Exception:  # pragma: no cover - shutdown must never raise
        log.debug("async cache client close failed", exc_info=True)


def check_connectivity() -> bool:
    """Verify Redis answers. Never raises; a cache outage is not a startup error."""
    client = get_client()
    if client is None:
        return False
    try:
        return bool(client.ping())
    except RedisError, OSError:
        _note_failure("ping", None)
        return False


def _note_failure(operation: str, error: BaseException | None) -> None:
    """Log a cache failure at most once per interval; never log values or keys."""
    now = time.monotonic()
    last = _last_failure_log.get(operation, 0.0)
    if now - last < FAILURE_LOG_INTERVAL_SECONDS:
        return
    _last_failure_log[operation] = now
    reason = type(error).__name__ if error is not None else "unavailable"
    log.warning("cache %s failed (%s); serving PostgreSQL result", operation, reason)


# --------------------------------------------------------------------- keys


def generation_key(scope: str, user_id: int | None = None) -> str:
    """Key holding the current generation token of one scope."""
    if user_id is None:
        return f"{KEY_PREFIX}:gen:{scope}"
    return f"{KEY_PREFIX}:gen:user:{int(user_id)}:{scope}"


def data_key(
    scope: str, generation: str, digest: str, user_id: int | None = None
) -> str:
    """Key of one cached response, bound to its generation and parameter digest."""
    if user_id is None:
        return f"{KEY_PREFIX}:{scope}:{generation}:{digest}"
    return f"{KEY_PREFIX}:user:{int(user_id)}:{scope}:{generation}:{digest}"


def snapshot_key(name: str) -> str:
    """Key of a shared service snapshot (currently the currency rates)."""
    return f"{KEY_PREFIX}:{name}"


def lease_key(name: str) -> str:
    """Key of a cross-process refresh lease for one shared snapshot."""
    return f"{KEY_PREFIX}:lease:{name}"


def _json_default(value: object) -> object:
    """Deterministic JSON form of the non-JSON-native values a policy may hold."""
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Enum):
        return value.value
    raise TypeError(f"unsupported cache parameter type: {type(value).__name__}")


def canonical_parameters(parameters: Mapping[str, Any]) -> str:
    """Canonical JSON of the effective query (sorted keys, no whitespace)."""
    return json.dumps(
        dict(parameters),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=_json_default,
    )


def parameters_digest(parameters: Mapping[str, Any]) -> str:
    """SHA-256 of the canonical parameters: the ``<hash>`` part of a data key."""
    canonical = canonical_parameters(parameters)
    return sha256(canonical.encode("utf-8")).hexdigest()


# -------------------------------------------------------- generations (write)


def _as_text(raw: bytes | str | None) -> str | None:
    """Normalise a reply to text; the client is configured with `decode_responses`."""
    if raw is None:
        return None
    return raw if isinstance(raw, str) else raw.decode("utf-8", "replace")


def current_generation(scope: str, user_id: int | None = None) -> str | None:
    """The generation to read under, creating one when the key is absent.

    A missing generation is replaced by a fresh random token rather than a
    constant, so entries cached under an evicted generation never become
    reachable again.
    """
    client = get_client()
    if client is None:
        return None
    key = generation_key(scope, user_id)
    try:
        existing = _as_text(client.get(key))
        if existing:
            return existing
        token = token_hex(16)
        client.set(key, token, nx=True, ex=GENERATION_TTL_SECONDS)
        winner = _as_text(client.get(key))
        # If the follow-up read fails the locally generated token is still safe:
        # it simply cannot match any previously written entry (a miss, not stale).
        return winner or token
    except (RedisError, OSError) as exc:
        metrics.record(scope, "error")
        _note_failure("generation read", exc)
        return None


def advance_generation(scope: str, user_id: int | None = None) -> bool:
    """Invalidate one scope by publishing a new generation token."""
    client = get_client()
    if client is None:
        return False
    try:
        client.set(
            generation_key(scope, user_id),
            token_hex(16),
            ex=GENERATION_TTL_SECONDS,
        )
        return True
    except (RedisError, OSError) as exc:
        _note_failure("invalidation", exc)
        return False


# ------------------------------------------------------------- read / publish


def _safe_delete(client: redis.Redis, key: str) -> None:
    try:
        client.delete(key)
    except (RedisError, OSError) as exc:  # pragma: no cover - best effort
        _note_failure("corrupt delete", exc)


def _publish(
    client: redis.Redis,
    scope: str,
    generation: str,
    key: str,
    payload: str,
    ttl: int,
    user_id: int | None,
) -> None:
    """Atomically store ``payload`` only while ``generation`` is still current."""
    if len(payload.encode("utf-8")) > MAX_ENTRY_BYTES:
        metrics.record(scope, "bypass")
        return
    try:
        published = client.eval(
            _PUBLISH_SCRIPT,
            2,
            generation_key(scope, user_id),
            key,
            generation,
            payload,
            ttl,
        )
    except (RedisError, OSError) as exc:
        metrics.record(scope, "error")
        _note_failure("publish", exc)
        return
    if published:
        metrics.record(scope, "write")
    else:
        # A mutation advanced the generation while this read was in flight; the
        # freshly loaded value is returned to this caller but never published.
        metrics.record(scope, "stale_publish")


def cached[T](
    *,
    scope: str,
    parameters: Mapping[str, Any],
    ttl: int,
    adapter: TypeAdapter[T],
    loader: Callable[[], T],
    user_id: int | None = None,
    eligible: bool = True,
) -> T:
    """Cache-Aside read of one validated response model.

    ``loader`` is the original PostgreSQL-backed operation and is always called on
    a miss, on every Redis failure and when the request is not cacheable. Only a
    successfully validated JSON hit skips it. Exceptions raised by ``loader``
    propagate unchanged and nothing is cached, so error responses can never be
    stored.
    """
    if not eligible:
        metrics.record(scope, "bypass")
        return loader()

    client = get_client()
    if client is None:
        metrics.record(scope, "bypass")
        return loader()

    started = time.perf_counter()
    generation = current_generation(scope, user_id)
    if generation is None:
        metrics.record(scope, "bypass", latency_seconds=time.perf_counter() - started)
        return loader()

    key = data_key(scope, generation, parameters_digest(parameters), user_id)
    try:
        raw = client.get(key)
    except (RedisError, OSError) as exc:
        metrics.record(scope, "error", latency_seconds=time.perf_counter() - started)
        _note_failure("read", exc)
        return loader()

    if raw is not None:
        try:
            value = adapter.validate_json(raw)
        except ValidationError, ValueError, TypeError:
            # A corrupt or outdated payload is a miss, and removing it makes the
            # next request publish a valid entry.
            metrics.record(scope, "corrupt")
            _safe_delete(client, key)
        else:
            metrics.record(scope, "hit", latency_seconds=time.perf_counter() - started)
            return value

    value = loader()
    metrics.record(scope, "miss", latency_seconds=time.perf_counter() - started)
    # A negative result (for example the `None` behind a 404) is never stored:
    # failed and missing-resource responses must not outlive their request.
    if value is not None:
        payload = (
            value.model_dump_json()
            if isinstance(value, BaseModel)
            else adapter.dump_json(value).decode("utf-8")
        )
        _publish(client, scope, generation, key, payload, ttl, user_id)
    return value


# ------------------------------------------- shared snapshots (async, generic)

#: Transport state of a shared-snapshot read. Kept explicit so a caller can tell
#: "no document yet" from "the cache is unreachable".
type SnapshotStatus = Literal["available", "missing", "unavailable"]


@dataclass(frozen=True, slots=True)
class SnapshotRead:
    """Outcome of reading one shared snapshot document from Redis.

    The three states are deliberately distinct, because "no document yet" and
    "Redis is gone" must lead to different decisions:

    * ``available`` — the document was read and is in ``payload``;
    * ``missing`` — Redis answered, but no document is stored;
    * ``unavailable`` — the client is absent or an actual Redis/network operation
      failed.

    Corrupt or unusable *content* is never reported here: that is a data
    condition detected by the caller's decoder, not a transport failure.
    """

    status: SnapshotStatus = "unavailable"
    payload: str | None = None


async def async_read_snapshot_status(name: str) -> SnapshotRead:
    """Read a shared snapshot document, keeping the transport state explicit."""
    client = get_async_client()
    if client is None:
        return SnapshotRead(status="unavailable")
    try:
        payload = _as_text(await client.get(snapshot_key(name)))
    except (RedisError, OSError) as exc:
        _note_failure("snapshot read", exc)
        return SnapshotRead(status="unavailable")
    if payload is None:
        return SnapshotRead(status="missing")
    return SnapshotRead(status="available", payload=payload)


async def async_read_snapshot(name: str) -> str | None:
    """Read a raw shared snapshot document, or ``None`` when unavailable."""
    read = await async_read_snapshot_status(name)
    return read.payload


async def async_write_snapshot(name: str, payload: str, ttl: int) -> bool:
    """Store a shared snapshot document; a failure is never fatal.

    Unconditional: for seeding and tests. A refresh path must use
    `async_write_snapshot_if_owner()` so it cannot overwrite another worker's
    document after losing the lease.
    """
    client = get_async_client()
    if client is None:
        return False
    try:
        await client.set(snapshot_key(name), payload, ex=ttl)
        return True
    except (RedisError, OSError) as exc:
        _note_failure("snapshot write", exc)
        return False


async def async_write_snapshot_if_owner(
    name: str, payload: str, ttl: int, token: str
) -> bool:
    """Store a shared snapshot only while ``token`` still owns its refresh lease.

    One atomic Lua script compares the lease value with the caller's token and
    writes only on a match, so the validity check and the write cannot be split by
    a competing worker. Returns ``False`` when the lease is absent, belongs to
    another worker, the token is empty, or Redis cannot answer.
    """
    if not token:
        return False
    client = get_async_client()
    if client is None:
        return False
    try:
        stored = await client.eval(
            _WRITE_SNAPSHOT_IF_OWNER_SCRIPT,
            2,
            lease_key(name),
            snapshot_key(name),
            token,
            payload,
            ttl,
        )
    except (RedisError, OSError) as exc:
        _note_failure("snapshot write", exc)
        return False
    return bool(stored)


@dataclass(frozen=True, slots=True)
class LeaseResult:
    """Outcome of trying to become the one process allowed to refresh a snapshot.

    `busy` and `unavailable` are deliberately distinct: a peer that already holds
    the lease must be waited for (no provider stampede), while an unreachable
    cache must never block a refresh.
    """

    status: Literal["acquired", "busy", "unavailable"] = "unavailable"
    token: str = ""


async def async_acquire_lease(
    name: str, ttl: int = SNAPSHOT_LEASE_SECONDS
) -> LeaseResult:
    """Try to become the single process allowed to refresh ``name``."""
    client = get_async_client()
    if client is None:
        return LeaseResult(status="unavailable")
    token = token_hex(16)
    try:
        acquired = await client.set(lease_key(name), token, nx=True, ex=ttl)
    except (RedisError, OSError) as exc:
        _note_failure("lease acquire", exc)
        return LeaseResult(status="unavailable")
    if acquired:
        return LeaseResult(status="acquired", token=token)
    return LeaseResult(status="busy")


async def async_release_lease(name: str, token: str) -> None:
    """Release a refresh lease only while it is still held by ``token``."""
    client = get_async_client()
    if client is None:
        return
    try:
        await client.eval(_RELEASE_LEASE_SCRIPT, 1, lease_key(name), token)
    except (RedisError, OSError) as exc:
        _note_failure("lease release", exc)


# ------------------------------------------------------------------ lifecycle


def initialize() -> bool:
    """Warm the client and verify connectivity without failing application start."""
    connected = check_connectivity()
    if connected:
        log.info("cache layer connected to Redis")
    else:
        log.warning(
            "cache layer is running without Redis; every cached read group "
            "falls back to PostgreSQL"
        )
    return connected


def shutdown() -> None:
    """Release the synchronous client (async clients are closed by the lifespan)."""
    close_client()
