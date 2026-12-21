"""Process-local admission control for UXO user runs and provider calls.

Single-process, in-memory concurrency policy replacing the historical global
120-requests-per-minute provider window:

* **Level A — active user runs**: a bounded semaphore admits independent runs
  immediately when capacity exists, allows only a brief bounded wait during
  transient contention and rejects sustained overload with a typed
  `CapacityExceededError` (HTTP 503 / `ai_capacity_exceeded`). The number of
  waiting requests is bounded as well. No persistent queue exists.
* **Level B — active provider calls**: a bounded semaphore held only for the
  lifetime of the real provider operation (`CountingModel.request` /
  `request_stream`) and released on completion, failure or cancellation.

Capacity relationship (documented, measured synthetically in tests):
`max_active_runs` (default 16) is deliberately lower than `max_provider_calls`
(default 24) so accepted runs keep progress capacity for their final responses
and nested specialist calls cannot starve already accepted work.

All state is process-local and resets on restart.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from app.services.errors import ServiceError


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


class RunAdmission:
    """Level A: bounded active runs + bounded waiting requests + brief wait."""

    def __init__(
        self,
        max_active: int = 16,
        max_waiting: int = 32,
        wait_seconds: float = 2.0,
    ) -> None:
        self.max_active = max(1, int(max_active))
        self.max_waiting = max(0, int(max_waiting))
        self.wait_seconds = max(0.0, float(wait_seconds))
        self._semaphore = asyncio.BoundedSemaphore(self.max_active)
        self._waiting = 0
        self._active = 0
        self._waiting_lock = asyncio.Lock()
        self.metrics = ConcurrencyMetrics()
        # Loop-agnostic creation: the semaphore is created lazily per running loop
        # so tests can use fresh event loops safely.
        self._loop: asyncio.AbstractEventLoop | None = None

    def _semaphore_for_loop(self) -> asyncio.BoundedSemaphore:
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._semaphore = asyncio.BoundedSemaphore(self.max_active)
            self._waiting = 0
            self._active = 0
            self._waiting_lock = asyncio.Lock()
        return self._semaphore

    async def acquire(self) -> float:
        """Admit one run or raise `CapacityExceededError`.

        Returns the admission wait in seconds. Callers MUST call `release()` in
        a `finally` block once the response stream is finished or closed.
        """
        semaphore = self._semaphore_for_loop()
        # Immediate admission when capacity exists.
        if not semaphore.locked():
            await semaphore.acquire()
            self._active += 1
            self.metrics.accepted_runs += 1
            self.metrics.admissions += 1
            self.metrics.active_runs_peak = max(
                self.metrics.active_runs_peak, self._active
            )
            return 0.0
        async with self._waiting_lock:
            if self._waiting >= self.max_waiting:
                self.metrics.rejected_runs += 1
                raise CapacityExceededError()
            self._waiting += 1
        started = time.monotonic()
        try:
            try:
                await asyncio.wait_for(semaphore.acquire(), timeout=self.wait_seconds)
            except TimeoutError:
                self.metrics.rejected_runs += 1
                raise CapacityExceededError() from None
        except BaseException:
            async with self._waiting_lock:
                self._waiting = max(0, self._waiting - 1)
            raise
        async with self._waiting_lock:
            self._waiting = max(0, self._waiting - 1)
        waited = time.monotonic() - started
        self._active += 1
        self.metrics.accepted_runs += 1
        self.metrics.admissions += 1
        self.metrics.total_admission_wait_seconds += waited
        self.metrics.active_runs_peak = max(self.metrics.active_runs_peak, self._active)
        return waited

    def release(self) -> None:
        if self._active <= 0:
            return
        self._active -= 1
        try:
            self._semaphore.release()
        except ValueError:  # pragma: no cover - defensive, BoundedSemaphore guard
            pass

    @property
    def active(self) -> int:
        return self._active

    @property
    def waiting(self) -> int:
        return self._waiting


class ProviderCallGate:
    """Level B: bounded concurrent provider operations with bounded wait."""

    def __init__(self, max_calls: int = 24, wait_seconds: float = 15.0) -> None:
        self.max_calls = max(1, int(max_calls))
        self.wait_seconds = max(0.0, float(wait_seconds))
        self._semaphore = asyncio.BoundedSemaphore(self.max_calls)
        self._active = 0
        self._loop: asyncio.AbstractEventLoop | None = None
        self.metrics = ConcurrencyMetrics()

    def _semaphore_for_loop(self) -> asyncio.BoundedSemaphore:
        loop = asyncio.get_running_loop()
        if self._loop is not loop:
            self._loop = loop
            self._semaphore = asyncio.BoundedSemaphore(self.max_calls)
            self._active = 0
        return self._semaphore

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[None]:
        """Hold one provider permit only for the real provider operation."""
        semaphore = self._semaphore_for_loop()
        if not semaphore.locked():
            await semaphore.acquire()
        else:
            try:
                await asyncio.wait_for(semaphore.acquire(), timeout=self.wait_seconds)
            except TimeoutError:
                self.metrics.provider_wait_timeouts += 1
                raise CapacityExceededError("AI provider capacity exceeded") from None
        self._active += 1
        self.metrics.provider_calls += 1
        self.metrics.provider_peak = max(self.metrics.provider_peak, self._active)
        try:
            yield
        finally:
            self._active = max(0, self._active - 1)
            try:
                semaphore.release()
            except ValueError:  # pragma: no cover
                pass

    @property
    def active(self) -> int:
        return self._active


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


class CapacityController:
    """Process-wide container of both levels; tests can reconfigure and reset."""

    def __init__(self, settings: CapacitySettings | None = None) -> None:
        self._lock = threading.Lock()
        self._settings = settings or CapacitySettings()
        self.runs = RunAdmission(
            self._settings.max_active_runs,
            self._settings.max_waiting_runs,
            self._settings.admission_wait_seconds,
        )
        self.providers = ProviderCallGate(
            self._settings.max_provider_calls,
            self._settings.provider_wait_seconds,
        )
        self.active_runs = ActiveRunRegistry()

    def configure(self, settings: CapacitySettings) -> None:
        with self._lock:
            self._settings = settings
            self.runs = RunAdmission(
                settings.max_active_runs,
                settings.max_waiting_runs,
                settings.admission_wait_seconds,
            )
            self.providers = ProviderCallGate(
                settings.max_provider_calls,
                settings.provider_wait_seconds,
            )

    def reset(self) -> None:
        with self._lock:
            self.runs = RunAdmission(
                self._settings.max_active_runs,
                self._settings.max_waiting_runs,
                self._settings.admission_wait_seconds,
            )
            self.providers = ProviderCallGate(
                self._settings.max_provider_calls,
                self._settings.provider_wait_seconds,
            )
            self.active_runs.clear()


capacity = CapacityController()


__all__ = [
    "ActiveRunRegistry",
    "ActiveRunRejectedError",
    "CapacityController",
    "CapacityExceededError",
    "CapacitySettings",
    "ProviderCallGate",
    "RunAdmission",
    "capacity",
]
