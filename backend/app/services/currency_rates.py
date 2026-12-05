"""Official daily exchange rates from the Bank of Russia.

Rates are presentation-only data: every monetary value of this application is
stored, calculated and persisted in RUB, so this module never touches the ORM,
the database, the cart or the order calculations. It only answers "how many
rubles is one unit of USD/EUR worth today" for display purposes.
"""

from __future__ import annotations

import asyncio
import codecs
import json
import logging
import re
import time
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import Final, Literal

import httpx

from app.core import cache
from app.services import cache_policy
from app.services.errors import ServiceUnavailableError

log = logging.getLogger(__name__)

#: Transport state of one shared-snapshot read (see `cache.SnapshotStatus`).
type SharedSnapshotStatus = Literal["available", "missing", "unavailable"]

# Fixed official endpoint. The optional `date_req` parameter is deliberately not
# sent: without it the provider answers with its latest registered daily document.
CBR_DAILY_URL: Final = "https://www.cbr.ru/scripts/XML_daily.asp"
BASE_CURRENCY: Final = "RUB"
REQUIRED_CURRENCIES: Final = ("USD", "EUR")

CONNECT_TIMEOUT_SECONDS: Final = 5.0
READ_TIMEOUT_SECONDS: Final = 10.0
REQUEST_DEADLINE_SECONDS: Final = 15.0
MAX_RESPONSE_BYTES: Final = 256 * 1024

CACHE_TTL_SECONDS: Final = 3600.0
FAILURE_COOLDOWN_SECONDS: Final = 60.0

# Bounded, asynchronous wait for a refresh another worker is already running.
# The provider request is capped at `REQUEST_DEADLINE_SECONDS` (15 s), so a waiter
# that polls for longer than that is guaranteed to see either the published
# snapshot or a holder that failed. The deadline stays below
# `cache.SNAPSHOT_LEASE_SECONDS` so the lease of an active refresh never expires
# while someone is still waiting for it.
SHARED_REFRESH_POLL_SECONDS: Final = 0.25
SHARED_REFRESH_MAX_WAIT_SECONDS: Final = 20.0

PROVIDER_UNAVAILABLE_MESSAGE: Final = "exchange rates are temporarily unavailable"

# The XML declaration is ASCII in every encoding this module accepts.
_DECLARATION_BYTES: Final = 512
_MAX_FIELD_LENGTH: Final = 32
_ENCODING_DECLARATION: Final = re.compile(
    rb"""encoding\s*=\s*["']([A-Za-z0-9._-]+)["']"""
)
_SUPPORTED_ENCODINGS: Final = frozenset({"utf-8", "cp1251"})
_UNSAFE_DECLARATION: Final = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)", re.IGNORECASE)
_DATE_PATTERN: Final = re.compile(r"\d{2}\.\d{2}\.\d{4}\Z")
_NOMINAL_PATTERN: Final = re.compile(r"\d{1,6}\Z")
_VALUE_PATTERN: Final = re.compile(r"\d{1,12}(?:[.,]\d{1,10})?\Z")


class CurrencyProviderError(Exception):
    """Internal provider failure; never exposed to API clients as-is."""


@dataclass(frozen=True, slots=True)
class CurrencyQuote:
    """One validated provider document."""

    rates: dict[str, Decimal]
    rate_date: date


@dataclass(frozen=True, slots=True)
class RateSnapshot:
    """Everything a client may see about the rates currently in use."""

    rates: dict[str, Decimal]
    rate_date: date
    fetched_at: datetime
    monotonic_at: float


def _declared_encoding(raw: bytes) -> str:
    """Return the document encoding only when it is one of the supported ones."""
    if raw.startswith(codecs.BOM_UTF8):
        return "utf-8"
    if raw.startswith(
        (
            codecs.BOM_UTF16_LE,
            codecs.BOM_UTF16_BE,
            codecs.BOM_UTF32_LE,
            codecs.BOM_UTF32_BE,
        )
    ):
        raise CurrencyProviderError("unsupported document encoding")
    match = _ENCODING_DECLARATION.search(raw[:_DECLARATION_BYTES])
    if match is None:
        # XML without an encoding declaration is UTF-8 by definition. Guessing
        # another legacy encoding would accept documents the provider never sends.
        return "utf-8"
    try:
        name = codecs.lookup(match.group(1).decode("ascii")).name
    except (LookupError, UnicodeDecodeError) as exc:
        raise CurrencyProviderError("unsupported document encoding") from exc
    if name not in _SUPPORTED_ENCODINGS:
        raise CurrencyProviderError("unsupported document encoding")
    return name


def _decode_document(raw: bytes) -> str:
    """Decode with the declared encoding and reject DTD/entity declarations.

    The check runs on the decoded text, so an alternative byte spelling of the
    markup cannot hide a declaration from it: every accepted encoding is an
    ASCII-compatible superset, hence `<!DOCTYPE`/`<!ENTITY` always decode to the
    same characters the parser will see.
    """
    encoding = _declared_encoding(raw)
    try:
        text = raw.decode(encoding)
    except UnicodeDecodeError as exc:
        raise CurrencyProviderError("undecodable document") from exc
    if _UNSAFE_DECLARATION.search(text):
        raise CurrencyProviderError("document type declarations are not accepted")
    return text


def _single_child_text(entry: ET.Element, tag: str) -> str:
    """Read a field that must be present exactly once and stay a bounded token."""
    matches = entry.findall(tag)
    if len(matches) != 1:
        raise CurrencyProviderError(f"{tag} must appear exactly once")
    raw = matches[0].text
    if raw is None:
        raise CurrencyProviderError(f"{tag} is missing")
    text = raw.strip()
    if not text or len(text) > _MAX_FIELD_LENGTH:
        raise CurrencyProviderError(f"{tag} is not a bounded value")
    return text


def _parse_rate_date(value: str | None) -> date:
    if value is None or not _DATE_PATTERN.match(value.strip()):
        raise CurrencyProviderError("invalid rate date")
    try:
        return datetime.strptime(value.strip(), "%d.%m.%Y").date()
    except ValueError as exc:
        raise CurrencyProviderError("invalid rate date") from exc


def _parse_nominal(text: str) -> int:
    if not _NOMINAL_PATTERN.match(text):
        raise CurrencyProviderError("invalid nominal")
    nominal = int(text)
    if nominal <= 0:
        raise CurrencyProviderError("invalid nominal")
    return nominal


def _parse_value(text: str) -> Decimal:
    """Parse the provider's decimal-comma value without binary floating point.

    The pattern above already restricts the text to plain digits with at most one
    separator, which is always a valid `Decimal` literal.
    """
    if not _VALUE_PATTERN.match(text):
        raise CurrencyProviderError("invalid value")
    value = Decimal(text.replace(",", "."))
    if not value.is_finite() or value <= 0:
        raise CurrencyProviderError("invalid value")
    return value


def _entries_by_code(root: ET.Element) -> dict[str, ET.Element]:
    """Select the required currency entries by `CharCode`, ignoring the rest."""
    found: dict[str, list[ET.Element]] = {code: [] for code in REQUIRED_CURRENCIES}
    for entry in root.findall("Valute"):
        codes = [
            (element.text or "").strip().upper()
            for element in entry.findall("CharCode")
        ]
        for code in REQUIRED_CURRENCIES:
            if code not in codes:
                continue
            if len(codes) != 1:
                raise CurrencyProviderError(f"ambiguous {code} entry")
            found[code].append(entry)
    entries: dict[str, ET.Element] = {}
    for code in REQUIRED_CURRENCIES:
        matches = found[code]
        if len(matches) != 1:
            raise CurrencyProviderError(f"{code} must appear exactly once")
        entries[code] = matches[0]
    return entries


def parse_currency_rates(raw: bytes) -> CurrencyQuote:
    """Validate and normalize one provider document; reject it as a whole."""
    _decode_document(raw)  # Encoding and unsafe-declaration gate before parsing.
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise CurrencyProviderError("malformed document") from exc
    if root.tag != "ValCurs":
        raise CurrencyProviderError("unexpected root element")
    rate_date = _parse_rate_date(root.get("Date"))
    rates: dict[str, Decimal] = {BASE_CURRENCY: Decimal(1)}
    for code, entry in _entries_by_code(root).items():
        nominal = _parse_nominal(_single_child_text(entry, "Nominal"))
        value = _parse_value(_single_child_text(entry, "Value"))
        # `Value / Nominal` is the single authoritative normalization formula. Both
        # operands are already validated as positive, so the quotient is positive.
        rates[code] = value / Decimal(nominal)
    return CurrencyQuote(rates=rates, rate_date=rate_date)


def _request_timeout() -> httpx.Timeout:
    return httpx.Timeout(
        READ_TIMEOUT_SECONDS,
        connect=CONNECT_TIMEOUT_SECONDS,
        write=READ_TIMEOUT_SECONDS,
        pool=CONNECT_TIMEOUT_SECONDS,
    )


async def _read_bounded_body(response: httpx.Response) -> bytes:
    """Stream the body and stop as soon as the decoded size limit is exceeded."""
    declared = (response.headers.get("content-length") or "").strip()
    if declared.isdigit() and int(declared) > MAX_RESPONSE_BYTES:
        raise CurrencyProviderError("provider response is too large")
    chunks: list[bytes] = []
    size = 0
    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > MAX_RESPONSE_BYTES:
            raise CurrencyProviderError("provider response is too large")
        chunks.append(chunk)
    return b"".join(chunks)


async def fetch_quote(
    *, transport: httpx.AsyncBaseTransport | None = None
) -> CurrencyQuote:
    """Fetch the latest daily document from the fixed CBR endpoint.

    A fresh client per call means no cookie jar or credential is ever reused, and
    the endpoint is a constant, so no request target can be influenced by a client.
    """
    try:
        async with asyncio.timeout(REQUEST_DEADLINE_SECONDS):
            async with (
                httpx.AsyncClient(
                    timeout=_request_timeout(),
                    follow_redirects=False,
                    verify=True,
                    transport=transport,
                ) as client,
                client.stream(
                    "GET", CBR_DAILY_URL, headers={"Accept": "application/xml"}
                ) as response,
            ):
                if response.status_code != httpx.codes.OK:
                    raise CurrencyProviderError("unexpected provider status")
                body = await _read_bounded_body(response)
    except CurrencyProviderError:
        raise
    except (TimeoutError, httpx.HTTPError, OSError) as exc:
        raise CurrencyProviderError("provider request failed") from exc
    return parse_currency_rates(body)


Fetcher = Callable[[], Awaitable[CurrencyQuote]]

# ── Shared snapshot across worker processes ────────────────────────────────

#: Snapshot age above which a cached document is no longer considered fresh.
#: It mirrors `CACHE_TTL_SECONDS`, which stays the process-local rule.
SHARED_FRESH_SECONDS: Final = CACHE_TTL_SECONDS
#: A tolerated clock difference when judging a snapshot's age.
MAX_CLOCK_SKEW_SECONDS: Final = 300.0
_SHARED_CODES: Final = (BASE_CURRENCY, *REQUIRED_CURRENCIES)


def encode_shared_snapshot(snapshot: RateSnapshot) -> str:
    """Serializable form of a validated snapshot.

    Only absolute UTC instants are stored. `RateSnapshot.monotonic_at` is a
    process-local freshness marker and is deliberately never written to Redis:
    a monotonic value from one process is meaningless in another.
    """
    return json.dumps(
        {
            "rates": {
                code: format(snapshot.rates[code], "f") for code in _SHARED_CODES
            },
            "rate_date": snapshot.rate_date.isoformat(),
            "fetched_at": snapshot.fetched_at.astimezone(UTC).isoformat(),
        },
        sort_keys=True,
        separators=(",", ":"),
    )


def decode_shared_snapshot(
    raw: str,
) -> tuple[dict[str, Decimal], date, datetime] | None:
    """Validate a shared document; an unexpected shape is rejected as a whole."""
    try:
        payload = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    rates_payload = payload.get("rates")
    if not isinstance(rates_payload, dict):
        return None
    rates: dict[str, Decimal] = {}
    for code in _SHARED_CODES:
        text = rates_payload.get(code)
        if not isinstance(text, str) or not _VALUE_PATTERN.match(text):
            return None
        try:
            value = Decimal(text)
        except InvalidOperation:  # pragma: no cover - the pattern already validates
            return None
        if not value.is_finite() or value <= 0:
            return None
        rates[code] = value
    rate_date_text = payload.get("rate_date")
    fetched_at_text = payload.get("fetched_at")
    if not isinstance(rate_date_text, str) or not isinstance(fetched_at_text, str):
        return None
    try:
        rate_date = date.fromisoformat(rate_date_text)
        fetched_at = datetime.fromisoformat(fetched_at_text)
    except ValueError:
        return None
    if fetched_at.tzinfo is None:
        return None
    return rates, rate_date, fetched_at.astimezone(UTC)


@dataclass(frozen=True, slots=True)
class SharedSnapshotRead:
    """Result of one shared-snapshot read, with the transport state kept explicit.

    `status` mirrors `cache.SnapshotRead`: a reachable Redis without a usable
    document is `missing`, while a failed/absent connection is `unavailable`. A
    corrupt or implausible document is a *data* condition and is reported as
    `missing` — Redis answered, there is simply nothing usable to adopt yet.
    """

    status: SharedSnapshotStatus = "unavailable"
    snapshot: RateSnapshot | None = None
    stale: bool = False


@dataclass(frozen=True, slots=True)
class SharedSnapshotStore:
    """Shares the validated snapshot between worker processes through Redis.

    The store is advisory: every method degrades to "unavailable" when Redis is
    down, and the caller then behaves exactly like a single-process install (own
    fetch, own stale fallback, own cooldown). No provider request is ever skipped
    because of a Redis failure.
    """

    name: str = cache_policy.CURRENCY_SNAPSHOT_NAME
    retention_seconds: int = cache_policy.CURRENCY_SNAPSHOT_RETENTION_SECONDS

    async def read(self) -> SharedSnapshotRead:
        """The shared snapshot, or why there is nothing to adopt right now."""
        read = await cache.async_read_snapshot_status(self.name)
        if read.payload is None:
            return SharedSnapshotRead(status=read.status)
        decoded = decode_shared_snapshot(read.payload)
        if decoded is None:
            log.warning("shared exchange-rate snapshot was rejected as invalid")
            return SharedSnapshotRead(status="missing")
        rates, rate_date, fetched_at = decoded
        age = (datetime.now(UTC) - fetched_at).total_seconds()
        if age < -MAX_CLOCK_SKEW_SECONDS:
            # A snapshot from the future is not trusted: it could stay "fresh"
            # far longer than its real lifetime.
            log.warning("shared exchange-rate snapshot has an implausible timestamp")
            return SharedSnapshotRead(status="missing")
        return SharedSnapshotRead(
            status="available",
            snapshot=RateSnapshot(
                rates=rates,
                rate_date=rate_date,
                fetched_at=fetched_at,
                # Filled in by the caller with its own monotonic marker.
                monotonic_at=0.0,
            ),
            stale=age >= SHARED_FRESH_SECONDS,
        )

    async def load(self) -> tuple[RateSnapshot, bool] | None:
        """The shared snapshot and whether it is already past its fresh window."""
        read = await self.read()
        if read.snapshot is None:
            return None
        return read.snapshot, read.stale

    async def save_if_owner(self, snapshot: RateSnapshot, token: str) -> bool:
        """Share the snapshot only while ``token`` still owns the refresh lease.

        Publication is guarded atomically in Redis, so a worker whose lease expired
        during its provider request cannot overwrite the newer owner's document.
        """
        return await cache.async_write_snapshot_if_owner(
            self.name,
            encode_shared_snapshot(snapshot),
            self.retention_seconds,
            token,
        )

    async def acquire(self) -> cache.LeaseResult:
        return await cache.async_acquire_lease(self.name)

    async def release(self, attempt: cache.LeaseResult) -> None:
        if attempt.status == "acquired" and attempt.token:
            await cache.async_release_lease(self.name, attempt.token)


class ExchangeRateCache:
    """Process-local rate snapshot with stale-on-failure semantics.

    The snapshot is fresh for one hour. After that the next request refreshes it;
    a failed refresh keeps the previous snapshot (reported as stale) and starts a
    one-minute cooldown, so an outage cannot produce one upstream request per view.

    `store` optionally shares the validated snapshot with other worker processes
    through Redis. Without it the class behaves exactly as before — one process,
    its own fetch, its own stale fallback and its own cooldown.
    """

    def __init__(
        self,
        *,
        fetcher: Fetcher | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        store: SharedSnapshotStore | None = None,
        wait_poll_seconds: float = SHARED_REFRESH_POLL_SECONDS,
        wait_max_seconds: float = SHARED_REFRESH_MAX_WAIT_SECONDS,
    ) -> None:
        self._fetcher: Fetcher = fetcher if fetcher is not None else fetch_quote
        self._monotonic = monotonic
        self._wall_clock = wall_clock
        self._store = store
        self._wait_poll_seconds = wait_poll_seconds
        self._wait_max_seconds = wait_max_seconds
        self._snapshot: RateSnapshot | None = None
        self._failure_at: float | None = None
        self._lock: asyncio.Lock | None = None
        self._lock_loop: asyncio.AbstractEventLoop | None = None

    def _refresh_lock(self) -> asyncio.Lock:
        # An `asyncio.Lock` binds to the first event loop that awaits it, while
        # every test client runs the application on a fresh loop.
        loop = asyncio.get_running_loop()
        if self._lock is None or self._lock_loop is not loop:
            self._lock = asyncio.Lock()
            self._lock_loop = loop
        return self._lock

    def _fresh_snapshot(self) -> RateSnapshot | None:
        snapshot = self._snapshot
        if snapshot is None:
            return None
        return (
            snapshot
            if self._monotonic() - snapshot.monotonic_at < CACHE_TTL_SECONDS
            else None
        )

    def _fallback(self) -> tuple[RateSnapshot, bool]:
        snapshot = self._snapshot
        if snapshot is None:
            raise ServiceUnavailableError(PROVIDER_UNAVAILABLE_MESSAGE)
        return snapshot, True

    def _adopt(self, snapshot: RateSnapshot) -> RateSnapshot:
        """Take a shared snapshot into this process with a local freshness marker.

        Only the absolute instants cross the process boundary; the monotonic
        marker is recomputed here so the one-hour rule keeps working locally
        while a snapshot that is already stale stays stale.
        """
        age = (self._wall_clock() - snapshot.fetched_at).total_seconds()
        adopted = RateSnapshot(
            rates=snapshot.rates,
            rate_date=snapshot.rate_date,
            fetched_at=snapshot.fetched_at,
            monotonic_at=self._monotonic() - max(age, 0.0),
        )
        self._snapshot = adopted
        return adopted

    async def _shared_read(self) -> SharedSnapshotRead:
        """One shared read, keeping the availability state explicit."""
        if self._store is None:
            return SharedSnapshotRead(status="unavailable")
        return await self._store.read()

    async def _shared(self) -> tuple[RateSnapshot, bool] | None:
        """The shared snapshot, or `None` when Redis has nothing usable."""
        read = await self._shared_read()
        if read.snapshot is None:
            return None
        return self._adopt(read.snapshot), read.stale

    async def _acquire_lease(self) -> cache.LeaseResult:
        if self._store is None:
            return cache.LeaseResult(status="unavailable")
        return await self._store.acquire()

    async def _refresh_from_provider(self) -> tuple[RateSnapshot, bool]:
        """Become the refresher, wait for the current one, or fail open.

        Coordination is driven by the *observed lease state*, never by a retry
        counter: while the last lease answer is `busy`, this worker only waits. A
        failed snapshot read is not permission to fetch — it only means the shared
        document cannot be consulted right now — so the loop sleeps cooperatively
        and re-checks ownership, always bounded by one monotonic deadline. Only a
        lease operation that itself reports `unavailable` (Redis unreachable)
        switches to the single-process refresh.
        """
        deadline = self._monotonic() + self._wait_max_seconds
        while True:
            if self._monotonic() >= deadline:
                # Bounded window exhausted: keep the existing contract (the local
                # stale snapshot if this process has one, otherwise the controlled
                # 503). Never fetch while another worker owns the refresh.
                return self._fallback()
            lease = await self._acquire_lease()
            if lease.status in ("acquired", "unavailable"):
                # An owned lease is a coordinated refresh; an unreachable Redis is
                # the only situation that permits a fail-open provider request.
                return await self._fetch_and_publish(lease)
            waited = await self._await_shared_refresh(deadline)
            if waited is not None:
                return waited
            # The holder is still alive but its document could not be read: wait
            # before re-checking ownership instead of spinning or fetching.
            await asyncio.sleep(self._wait_poll_seconds)

    async def _fetch_and_publish(
        self, lease: cache.LeaseResult
    ) -> tuple[RateSnapshot, bool]:
        """Fetch from the provider, publish locally and share only when owned.

        With an owned lease the shared document is re-checked first: another worker
        may have published between the read that started this refresh and the
        acquisition, and that document is newer than anything fetched here. The
        successful result is always kept locally; shared publication goes through
        the token-checked atomic write, so an expired owner can never overwrite the
        current owner's document. Only a lease this call actually acquired is ever
        released.
        """
        try:
            if lease.status == "acquired":
                read = await self._shared_read()
                if read.snapshot is not None:
                    if not read.stale:
                        # Published while this worker was acquiring the lease.
                        self._failure_at = None
                        return self._adopt(read.snapshot), False
                    # Keep the expired document as the local fallback candidate, but
                    # do not let it prevent a legitimate refresh by the owner.
                    self._adopt(read.snapshot)
            try:
                quote = await self._fetcher()
            except Exception as exc:  # Every provider failure must fall back.
                # Never propagate upstream detail to the client; the fixed message
                # and the exception type are enough for server-side diagnosis.
                log.warning("exchange rate refresh failed (%s)", type(exc).__name__)
                self._failure_at = self._monotonic()
                return self._fallback()
            snapshot = RateSnapshot(
                rates=quote.rates,
                rate_date=quote.rate_date,
                fetched_at=self._wall_clock(),
                monotonic_at=self._monotonic(),
            )
            # One immutable assignment publishes a fully validated snapshot.
            self._snapshot = snapshot
            self._failure_at = None
            if self._store is not None and lease.status == "acquired" and lease.token:
                # Best effort: a rejected or failed guarded write never discards the
                # locally validated rates.
                await self._store.save_if_owner(snapshot, lease.token)
            return snapshot, False
        finally:
            if self._store is not None:
                await self._store.release(lease)

    async def _await_shared_refresh(
        self, deadline: float
    ) -> tuple[RateSnapshot, bool] | None:
        """Wait, cooperatively and for a bounded time, for the lease holder.

        Returns a definitive answer, or `None` when Redis became unreachable and
        the caller must fall back to an uncoordinated refresh.

        A fresh snapshot that appears is adopted; an expired one is served through
        the existing stale fallback; if nothing usable arrives before `deadline` the
        caller gets the established controlled failure. `asyncio.sleep()` suspends
        this task and lets the event loop run, so a slow refresh never blocks other
        requests, and an outer cancellation propagates (`CancelledError` is a
        `BaseException` and is not caught here).
        """
        read = await self._shared_read()
        if read.status == "unavailable":
            return None
        if read.snapshot is not None:
            return self._adopt_shared(read)

        while True:
            if self._monotonic() >= deadline:
                # Nothing appeared within the bounded window: keep the existing
                # contract (stale snapshot if we have one, otherwise 503).
                return self._fallback()
            await asyncio.sleep(self._wait_poll_seconds)
            read = await self._shared_read()
            if read.status == "unavailable":
                return None
            if read.snapshot is not None:
                return self._adopt_shared(read)

    def _adopt_shared(self, read: SharedSnapshotRead) -> tuple[RateSnapshot, bool]:
        """Adopt a shared snapshot: fresh is returned, expired is a stale answer."""
        assert read.snapshot is not None  # narrowed by the caller
        adopted = self._adopt(read.snapshot)
        if not read.stale:
            self._failure_at = None
            return adopted, False
        # Preserved behaviour: an expired snapshot is still a usable answer, so a
        # peer's refresh in progress must not turn it into a failure.
        return self._fallback()

    async def snapshot(self) -> tuple[RateSnapshot, bool]:
        """Return the snapshot in use and whether it is a stale fallback."""
        fresh = self._fresh_snapshot()
        if fresh is not None:
            return fresh, False
        async with self._refresh_lock():
            fresh = self._fresh_snapshot()  # Another waiter may have just refreshed.
            if fresh is not None:
                return fresh, False
            shared = await self._shared()
            if shared is not None:
                snapshot, stale = shared
                if not stale:
                    self._failure_at = None
                    return snapshot, False
            failure_at = self._failure_at
            if (
                failure_at is not None
                and self._monotonic() - failure_at < FAILURE_COOLDOWN_SECONDS
            ):
                return self._fallback()
            return await self._refresh_from_provider()


_cache = ExchangeRateCache(store=SharedSnapshotStore())


async def get_rates() -> tuple[RateSnapshot, bool]:
    """Public entry point used by the API route."""
    return await _cache.snapshot()
