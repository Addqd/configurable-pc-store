"""Deterministic test doubles for the shared cache layer.

Nothing here touches PostgreSQL, and nothing here reaches the real Redis: the
project has no isolated test database, and a test must never write to the
development cache. The doubles implement exactly the operations the production
code uses, including the atomic conditional publish, so a test can prove the
generation check and still run in milliseconds.
"""

from __future__ import annotations

from typing import Any

import redis

PUBLISH_MARKER = "redis.call('SET', KEYS[2]"
COMPARE_AND_SET_MARKER = "redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])"
RELEASE_MARKER = "redis.call('DEL', KEYS[1])"


class FakeClock:
    """Controllable monotonic clock for TTL assertions."""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class FakeRedis:
    """In-memory Redis with the exact semantics the cache layer relies on."""

    def __init__(self) -> None:
        self.store: dict[str, str] = {}
        self.expires_at: dict[str, float] = {}
        self.clock = FakeClock()
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.failure: Exception | None = None
        self.closed = False
        self.on_eval: Any = None

    # -- helpers ----------------------------------------------------------
    def fail_with(self, error: Exception) -> None:
        self.failure = error

    def recover(self) -> None:
        self.failure = None

    def _guard(self, operation: str, *args: Any) -> None:
        self.calls.append((operation, args))
        if self.failure is not None:
            raise self.failure

    def _expired(self, key: str) -> bool:
        deadline = self.expires_at.get(key)
        return deadline is not None and self.clock.now >= deadline

    def _raw_get(self, key: str) -> str | None:
        if self._expired(key):
            self.store.pop(key, None)
            self.expires_at.pop(key, None)
            return None
        return self.store.get(key)

    def _raw_set(self, key: str, value: str, ex: int | None) -> None:
        self.store[key] = value
        if ex is None:
            self.expires_at.pop(key, None)
        else:
            self.expires_at[key] = self.clock.now + float(ex)

    def operations(self, operation: str) -> list[tuple[str, tuple[Any, ...]]]:
        return [entry for entry in self.calls if entry[0] == operation]

    # -- redis API --------------------------------------------------------
    def ping(self) -> bool:
        self._guard("ping")
        return True

    def get(self, key: str) -> str | None:
        self._guard("get", key)
        return self._raw_get(key)

    def set(
        self,
        key: str,
        value: str,
        *,
        nx: bool = False,
        ex: int | None = None,
        **kwargs: Any,
    ) -> bool | None:
        self._guard("set", key, value, nx, ex)
        if nx and self._raw_get(key) is not None:
            return None
        self._raw_set(key, value, ex)
        return True

    def delete(self, *keys: str) -> int:
        self._guard("delete", *keys)
        removed = 0
        for key in keys:
            if self.store.pop(key, None) is not None:
                removed += 1
            self.expires_at.pop(key, None)
        return removed

    def eval(self, script: str, numkeys: int, *params: Any) -> int:
        self._guard("eval", script, numkeys, *params)
        if self.on_eval is not None:
            self.on_eval(script, numkeys, params)
        if PUBLISH_MARKER in script:
            generation_key, data_key, expected, payload, ttl = params
            if self._raw_get(generation_key) == expected:
                self._raw_set(data_key, payload, int(ttl))
                return 1
            return 0
        if RELEASE_MARKER in script:
            key, token = params
            if self._raw_get(key) == token:
                self.delete(key)
                return 1
            return 0
        raise AssertionError("the cache layer issued an unexpected script")

    def close(self) -> None:
        self.closed = True


class FakeAsyncRedis:
    """Minimal asyncio client for the shared-snapshot helpers.

    Lease keys carry a real expiry measured on a controllable clock, so a test can
    prove that a lease survives a long provider request and still expires in the
    end without sleeping.
    """

    def __init__(self, clock: FakeClock | None = None) -> None:
        self.store: dict[str, str] = {}
        self.expires_at: dict[str, float] = {}
        self.clock = clock if clock is not None else FakeClock()
        self.failure: Exception | None = None
        self.closed = False

    def _guard(self) -> None:
        if self.failure is not None:
            raise self.failure

    def fail_with(self, error: Exception) -> None:
        self.failure = error

    def recover(self) -> None:
        self.failure = None

    def _expired(self, key: str) -> bool:
        deadline = self.expires_at.get(key)
        return deadline is not None and self.clock() >= deadline

    def _read(self, key: str) -> str | None:
        if self._expired(key):
            self.store.pop(key, None)
            self.expires_at.pop(key, None)
            return None
        return self.store.get(key)

    def _write(self, key: str, value: str, ex: int | None) -> None:
        self.store[key] = value
        if ex is None:
            self.expires_at.pop(key, None)
        else:
            self.expires_at[key] = self.clock() + float(ex)

    async def get(self, key: str) -> str | None:
        self._guard()
        return self._read(key)

    async def set(
        self, key: str, value: str, *, nx: bool = False, ex: int | None = None
    ) -> bool | None:
        self._guard()
        if nx and self._read(key) is not None:
            return None
        self._write(key, value, ex)
        return True

    async def delete(self, *keys: str) -> int:
        self._guard()
        removed = 0
        for key in keys:
            removed += 1 if self.store.pop(key, None) is not None else 0
            self.expires_at.pop(key, None)
        return removed

    async def eval(self, script: str, numkeys: int, *params: Any) -> int:
        self._guard()
        if RELEASE_MARKER in script:
            key, token = params
            if self._read(key) == token:
                self.store.pop(key, None)
                self.expires_at.pop(key, None)
                return 1
            return 0
        if COMPARE_AND_SET_MARKER in script:
            # Token-checked publication: compare the lease with the caller's token
            # and write the document in one step, exactly like the real script.
            lease, document, token, payload, ttl = params
            if self._read(lease) == token:
                self._write(document, payload, int(ttl))
                return 1
            return 0
        raise AssertionError("the cache layer issued an unexpected async script")

    async def aclose(self) -> None:
        self.closed = True


class FakeTransaction:
    """Stand-in for `SessionTransaction`: only `nested` and `parent` are read."""

    def __init__(
        self,
        *,
        parent: FakeTransaction | None = None,
        nested: bool = False,
    ) -> None:
        self.parent = parent
        self.nested = nested


class FakeSession:
    """Stand-in for the `Session` attributes the invalidation hooks read.

    The production hooks never execute SQL here, so the double only models the
    transaction stack (`get_transaction`, `get_nested_transaction`) and the
    `Session.info` bag the pending invalidations live in.
    """

    def __init__(self) -> None:
        self.info: dict[str, Any] = {}
        self._root = FakeTransaction()
        self._nested: FakeTransaction | None = None

    def get_transaction(self) -> FakeTransaction:
        return self._root

    def get_nested_transaction(self) -> FakeTransaction | None:
        return self._nested

    # -- collaborators used by the admin write paths -----------------------
    def refresh(self, *args: Any, **kwargs: Any) -> None:
        """No-op: the doubles never hold database state to expire."""

    # -- event emitters ---------------------------------------------------
    def open_savepoint(self) -> FakeTransaction:
        nested = FakeTransaction(parent=self._root, nested=True)
        self._nested = nested
        return nested

    def release_savepoint(self) -> None:
        """`RELEASE SAVEPOINT`: `after_commit` runs while the handle is still set."""
        from app.services import cache_invalidation

        cache_invalidation._settle_committed_invalidations(self)  # type: ignore[arg-type]
        self._nested = None

    def rollback_savepoint(self) -> None:
        from app.services import cache_invalidation

        nested = self._nested
        cache_invalidation._discard_rolled_back_invalidations(  # type: ignore[arg-type]
            self, nested
        )
        self._nested = None

    def commit_outer(self) -> None:
        from app.services import cache_invalidation

        cache_invalidation._settle_committed_invalidations(self)  # type: ignore[arg-type]

    def rollback_outer(self) -> None:
        from app.services import cache_invalidation

        cache_invalidation._discard_rolled_back_invalidations(  # type: ignore[arg-type]
            self, self._root
        )

    def close(self) -> None:
        """`Session.close()` ends every open transaction without a rollback event."""
        from app.services import cache_invalidation

        cache_invalidation._discard_abandoned_invalidations(  # type: ignore[arg-type]
            self, self._root
        )
        self._nested = None


def connection_error() -> Exception:
    return redis.exceptions.ConnectionError("redis is unreachable")


def timeout_error() -> Exception:
    return redis.exceptions.TimeoutError("redis timed out")
