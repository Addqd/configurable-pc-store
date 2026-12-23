"""Process-local admission control for UXO user runs and provider calls.

Single-process, in-memory concurrency policy replacing the historical global
120-requests-per-minute provider window:

* **Level A — active user runs**: a bounded capacity admits independent runs
  immediately when capacity exists, allows only a brief bounded wait during
  transient contention and rejects sustained overload with a typed
  `CapacityExceededError` (HTTP 503 / `ai_capacity_exceeded`). The number of
  waiting requests is bounded as well. No persistent queue exists.
* **Level B — active provider calls**: the same controller held only for the
  lifetime of the real provider operation (`CountingModel.request` /
  `request_stream`) and released on completion, failure or cancellation.

Capacity relationship (documented, measured synthetically in tests):
`max_active_runs` (default 16) is deliberately lower than `max_provider_calls`
(default 24) so accepted runs keep progress capacity for their final responses
and nested specialist calls cannot starve already accepted work.

Administrative reservation: the storefront population (UXO) may not occupy the
whole process capacity, otherwise an administrator request could never start.
One active-run slot and one provider-call slot are reserved for the trusted
`bao` domain: UXO alone is bounded to `max_active_runs - 1` runs and
`max_provider_calls - 1` provider calls, while BAO may use the shared capacity
and its own reservation. Both numbers stay inside the unchanged global limits.
The domain is a server-side constant of the endpoint, never a client field. A
capacity of one slot keeps working: no reservation is taken from the storefront
when there is nothing to reserve. The reservation is a policy of the process
controller (`CapacityController`, which always configures it); a standalone
`RunAdmission` / `ProviderCallGate` created without it has no domain split.

All state is process-local and resets on restart.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Literal

from app.services.errors import ServiceError

#: Trusted, server-derived execution domain of one request. It is chosen by the
#: endpoint (never by a client-supplied field) and decides whether the reserved
#: administrative capacity may be used.
ExecutionDomain = Literal["uxo", "bao"]

UXO_DOMAIN: ExecutionDomain = "uxo"
BAO_DOMAIN: ExecutionDomain = "bao"
DOMAINS: tuple[ExecutionDomain, ...] = (UXO_DOMAIN, BAO_DOMAIN)


class CapacityExceededError(ServiceError):
    """Local overload: no capacity admitted within the bounded wait."""

    status_code = 503
    code = "ai_capacity_exceeded"

    def __init__(self, message: str = "AI capacity exceeded") -> None:
        super().__init__(message)


class ActiveRunRejectedError(ServiceError):
    """Duplicate active generation for the same verified owner + conversation."""

    status_code = 409
    code = "ai_run_in_progress"

    def __init__(self, message: str = "AI run already in progress") -> None:
        super().__init__(message)


@dataclass
class ConcurrencyMetrics:
    """Cumulative counters for tests and diagnostics (never per-user data)."""

    accepted_runs: int = 0
    rejected_runs: int = 0
    active_runs_peak: int = 0
    provider_calls: int = 0
    provider_peak: int = 0
    provider_wait_timeouts: int = 0
    total_admission_wait_seconds: float = 0.0
    admissions: int = 0


@dataclass
class DomainCounters:
    """Lightweight per-domain diagnostics. Never carries request content."""

    active: int = 0
    waiting: int = 0
    admitted: int = 0
    rejected: int = 0
    peak: int = 0


@dataclass
class RunPermit:
    """One admitted run permit. It can be released exactly once.

    Ownership is explicit: the component that acquired the permit hands it to
    whoever owns the response lifecycle (the streaming wrapper). Releasing an
    already released permit is a safe no-op, so an exception handler and a
    `finally` block can never return the same permit twice and inflate the
    shared capacity counters.
    """

    admission: RunAdmission
    waited: float = 0.0
    domain: ExecutionDomain = UXO_DOMAIN
    #: True when the permit consumed the administrative reservation instead of
    #: one shared token, so the release path returns it to the same pool.
    reserved: bool = False
    released: bool = False

    def release(self) -> bool:
        if self.released:
            return False
        self.released = True
        self.admission._release_one(self)
        return True


class RunAdmission:
    """Level A: bounded active runs + bounded waiting requests + brief wait."""

    def __init__(
        self,
        max_active: int = 16,
        max_waiting: int = 32,
        wait_seconds: float = 2.0,
        reserved_bao: int = 0,
    ) -> None:
        self.max_active = max(1, int(max_active))
        self.max_waiting = max(0, int(max_waiting))
        self.wait_seconds = max(0.0, float(wait_seconds))
        # Bounded reservation: never more than the configured capacity minus the
        # one slot the storefront itself must always be able to use.
        self.reserved_bao = max(0, min(int(reserved_bao), self.max_active - 1))
        self.shared_capacity = self.max_active - self.reserved_bao
        self._semaphore = asyncio.BoundedSemaphore(self.shared_capacity)
        self._waiting = 0
        self._active = 0
        self._reserved_in_use = 0
        self._waiting_lock = asyncio.Lock()
        self.metrics = ConcurrencyMetrics()
        self.domain: dict[str, DomainCounters] = {
            name: DomainCounters() for name in DOMAINS
        }
        # Legacy acquire()/release() permits without explicit ownership.
        self._legacy_permits: list[RunPermit] = []
        # Loop-agnostic creation: the semaphore is created lazily per running loop
        # so tests can use fresh event loops safely.
        self._loop: asyncio.AbstractEventLoop | None = None

    def _semaphore_for_loop(self) -> asyncio.BoundedSemaphore:
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._semaphore = asyncio.BoundedSemaphore(self.shared_capacity)
            self._waiting = 0
            self._active = 0
            self._reserved_in_use = 0
            self._legacy_permits = []
            self._waiting_lock = asyncio.Lock()
            for counters in self.domain.values():
                counters.active = 0
                counters.waiting = 0
        return self._semaphore

    async def acquire_lease(self, domain: ExecutionDomain = UXO_DOMAIN) -> RunPermit:
        """Admit one run of `domain` and return its single-use permit.

        Raises `CapacityExceededError` when no capacity became available within
        the bounded wait. Cancellation while waiting releases the waiting slot
        and never grants a permit; a permit already granted to a cancelled call
        is returned to the pool before the cancellation propagates.
        """
        semaphore = self._semaphore_for_loop()
        counters = self.domain[domain]
        # 1) Shared capacity: taking it performs no suspension point, so the
        #    check and the acquisition cannot interleave with another task.
        if not semaphore.locked():
            await semaphore.acquire()
            return self._admitted(domain, 0.0, reserved=False)
        # 2) The administrative reservation is never queued behind the
        #    storefront population, including a full storefront waiting list.
        if domain == BAO_DOMAIN and self._take_reserved():
            return self._admitted(domain, 0.0, reserved=True)
        # 3) Bounded waiting inside the shared pool.
        async with self._waiting_lock:
            if self._waiting >= self.max_waiting:
                self.metrics.rejected_runs += 1
                counters.rejected += 1
                raise CapacityExceededError()
            self._waiting += 1
            counters.waiting += 1
        started = time.monotonic()
        admitted = False
        try:
            try:
                async with asyncio.timeout(self.wait_seconds):
                    await semaphore.acquire()
            except TimeoutError:
                self.metrics.rejected_runs += 1
                counters.rejected += 1
                raise CapacityExceededError() from None
            admitted = True
            return self._admitted(domain, time.monotonic() - started)
        except BaseException:
            if admitted:
                # Cancelled right after the token was granted: return it so a
                # cancelled request never consumes permanent capacity.
                self._release_shared_token(semaphore)
            raise
        finally:
            # Synchronous finalization: no suspension point can be cancelled
            # between the acquisition and the waiting-counter update.
            self._waiting = max(0, self._waiting - 1)
            counters.waiting = max(0, counters.waiting - 1)

    def _take_reserved(self) -> bool:
        if self._reserved_in_use >= self.reserved_bao:
            return False
        self._reserved_in_use += 1
        return True

    def _admitted(
        self,
        domain: ExecutionDomain,
        waited: float,
        *,
        reserved: bool = False,
    ) -> RunPermit:
        self._active += 1
        self.metrics.accepted_runs += 1
        self.metrics.admissions += 1
        if waited > 0:
            self.metrics.total_admission_wait_seconds += waited
        self.metrics.active_runs_peak = max(self.metrics.active_runs_peak, self._active)
        counters = self.domain[domain]
        counters.admitted += 1
        counters.active += 1
        counters.peak = max(counters.peak, counters.active)
        return RunPermit(
            admission=self, waited=waited, domain=domain, reserved=reserved
        )

    async def acquire(self) -> float:
        """Legacy admission without an explicit permit.

        Returns the admission wait in seconds. The matching permit is kept in a
        stack so that a repeated `release()` call from the same admission pair
        is a no-op instead of releasing foreign capacity.
        """
        permit = await self.acquire_lease()
        self._legacy_permits.append(permit)
        return permit.waited

    def release(self) -> bool:
        """Release the most recent legacy permit; never releases twice."""
        while self._legacy_permits:
            permit = self._legacy_permits.pop()
            if permit.release():
                return True
        return False

    def _release_one(self, permit: RunPermit) -> None:
        if self._active <= 0:
            return
        self._active -= 1
        counters = self.domain.get(permit.domain)
        if counters is not None:
            counters.active = max(0, counters.active - 1)
        if permit.reserved:
            self._reserved_in_use = max(0, self._reserved_in_use - 1)
            return
        self._release_shared_token(self._semaphore)

    @staticmethod
    def _release_shared_token(semaphore: asyncio.BoundedSemaphore) -> None:
        try:
            semaphore.release()
        except ValueError:  # pragma: no cover - defensive, BoundedSemaphore guard
            pass

    @property
    def active(self) -> int:
        return self._active

    @property
    def waiting(self) -> int:
        return self._waiting

    @property
    def reserved_in_use(self) -> int:
        return self._reserved_in_use


class ProviderCallGate:
    """Level B: bounded concurrent provider operations with bounded wait."""

    def __init__(
        self,
        max_calls: int = 24,
        wait_seconds: float = 15.0,
        reserved_bao: int = 0,
    ) -> None:
        self.max_calls = max(1, int(max_calls))
        self.wait_seconds = max(0.0, float(wait_seconds))
        self.reserved_bao = max(0, min(int(reserved_bao), self.max_calls - 1))
        self.shared_capacity = self.max_calls - self.reserved_bao
        self._semaphore = asyncio.BoundedSemaphore(self.shared_capacity)
        self._active = 0
        self._reserved_in_use = 0
        self._loop: asyncio.AbstractEventLoop | None = None
        self.metrics = ConcurrencyMetrics()
        self.domain: dict[str, DomainCounters] = {
            name: DomainCounters() for name in DOMAINS
        }

    def _semaphore_for_loop(self) -> asyncio.BoundedSemaphore:
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._semaphore = asyncio.BoundedSemaphore(self.shared_capacity)
            self._active = 0
            self._reserved_in_use = 0
            for counters in self.domain.values():
                counters.active = 0
        return self._semaphore

    def _take_reserved(self) -> bool:
        if self._reserved_in_use >= self.reserved_bao:
            return False
        self._reserved_in_use += 1
        return True

    @asynccontextmanager
    async def slot(self, domain: ExecutionDomain = UXO_DOMAIN) -> AsyncIterator[None]:
        """Hold one provider permit only for the real provider operation."""
        semaphore = self._semaphore_for_loop()
        counters = self.domain[domain]
        reserved = False
        if not semaphore.locked():
            await semaphore.acquire()
        elif domain == BAO_DOMAIN and self._take_reserved():
            reserved = True
        else:
            try:
                async with asyncio.timeout(self.wait_seconds):
                    await semaphore.acquire()
            except TimeoutError:
                self.metrics.provider_wait_timeouts += 1
                counters.rejected += 1
                raise CapacityExceededError("AI provider capacity exceeded") from None
        self._active += 1
        counters.active += 1
        counters.admitted += 1
        counters.peak = max(counters.peak, counters.active)
        self.metrics.provider_calls += 1
        self.metrics.provider_peak = max(self.metrics.provider_peak, self._active)
        try:
            yield
        finally:
            self._active = max(0, self._active - 1)
            counters.active = max(0, counters.active - 1)
            if reserved:
                self._reserved_in_use = max(0, self._reserved_in_use - 1)
            else:
                RunAdmission._release_shared_token(semaphore)

    @property
    def active(self) -> int:
        return self._active

    @property
    def reserved_in_use(self) -> int:
        return self._reserved_in_use


class ActiveRunRegistry:
    """One active generation per verified owner + conversation.

    Entries are removed when the stream finishes/closes; a stale entry (for
    example after a crashed disconnect path) expires after `ttl_seconds` so a
    dead run can never permanently block a conversation.
    """

    def __init__(self, ttl_seconds: float = 300.0) -> None:
        self._ttl = max(1.0, float(ttl_seconds))
        self._entries: dict[tuple[str, str], float] = {}
        self._lock = threading.Lock()

    def _cleanup(self, now: float) -> None:
        expired = [
            key for key, started in self._entries.items() if now - started > self._ttl
        ]
        for key in expired:
            self._entries.pop(key, None)

    def acquire(self, owner_key: str, conversation_id: str) -> bool:
        now = time.monotonic()
        key = (owner_key, conversation_id)
        with self._lock:
            self._cleanup(now)
            if key in self._entries:
                return False
            self._entries[key] = now
            return True

    def release(self, owner_key: str, conversation_id: str) -> None:
        with self._lock:
            self._entries.pop((owner_key, conversation_id), None)

    def size(self) -> int:
        with self._lock:
            self._cleanup(time.monotonic())
            return len(self._entries)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


@dataclass
class CapacitySettings:
    max_active_runs: int = 16
    max_waiting_runs: int = 32
    admission_wait_seconds: float = 2.0
    max_provider_calls: int = 24
    provider_wait_seconds: float = 15.0
    #: Reserved administrative capacity; clamped to the configured totals.
    bao_reserved_runs: int = 1
    bao_reserved_provider_calls: int = 1


class CapacityController:
    """Process-wide container of both levels; tests can reconfigure and reset."""

    def __init__(self, settings: CapacitySettings | None = None) -> None:
        self._lock = threading.Lock()
        self._settings = settings or CapacitySettings()
        self.runs = self._build_runs(self._settings)
        self.providers = self._build_providers(self._settings)
        self.active_runs = ActiveRunRegistry()

    @staticmethod
    def _build_runs(settings: CapacitySettings) -> RunAdmission:
        return RunAdmission(
            settings.max_active_runs,
            settings.max_waiting_runs,
            settings.admission_wait_seconds,
            settings.bao_reserved_runs,
        )

    @staticmethod
    def _build_providers(settings: CapacitySettings) -> ProviderCallGate:
        return ProviderCallGate(
            settings.max_provider_calls,
            settings.provider_wait_seconds,
            settings.bao_reserved_provider_calls,
        )

    def configure(self, settings: CapacitySettings) -> None:
        with self._lock:
            self._settings = settings
            self.runs = self._build_runs(settings)
            self.providers = self._build_providers(settings)

    def reset(self) -> None:
        with self._lock:
            self.runs = self._build_runs(self._settings)
            self.providers = self._build_providers(self._settings)
            self.active_runs.clear()


capacity = CapacityController()


__all__ = [
    "BAO_DOMAIN",
    "DOMAINS",
    "UXO_DOMAIN",
    "ActiveRunRegistry",
    "ActiveRunRejectedError",
    "CapacityController",
    "CapacityExceededError",
    "CapacitySettings",
    "ConcurrencyMetrics",
    "DomainCounters",
    "ExecutionDomain",
    "ProviderCallGate",
    "RunAdmission",
    "RunPermit",
    "capacity",
]
