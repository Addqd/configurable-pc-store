"""The characteristic dictionary cache is used by its read-only production path.

`spec_service.cached_options()` existed but nothing in `app/` called it, so the
`SPEC_OPTIONS` policy never ran. The admin product editor (`GET
/api/v1/admin/categories/{category_id}/characteristics`) is its only legitimate
read-only consumer: the write path must keep reading the transaction's own rows.

These tests exercise the real caching wrapper (with `FakeRedis`) and the real
`serialize_definition_fields()` contract, so they prove both the cache behaviour
and the unchanged response shape without a PostgreSQL database.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import HTTPException

from app.core import cache
from app.schemas.admin_products import CharacteristicDefinitionsOut
from app.services import cache_invalidation, product_admin_service, spec_service
from tests.cache_fakes import FakeRedis, FakeSession

CATEGORY_SLUG = "gpu"


class Category:
    def __init__(self, category_id: int, name: str = "Видеокарты") -> None:
        self.id = category_id
        self.name = name


class Db:
    """Only `get(Category, id)` is used by the admin editor loader."""

    def __init__(self, categories: dict[int, Category]) -> None:
        self.categories = categories

    def get(self, model: object, key: object) -> Category | None:
        return self.categories.get(int(key))  # type: ignore[arg-type]


def _definition(
    definition_id: int, code: str, *, category_id: int = 1, sort_order: int = 0
) -> spec_service.CharacteristicDefinition:
    return spec_service.CharacteristicDefinition(
        id=definition_id,
        category_id=category_id,
        category_slug=CATEGORY_SLUG,
        code=code,
        name=code.upper(),
        data_type="string",
        unit=None,
        sort_order=sort_order,
        is_required=False,
        show_in_short=False,
        show_in_details=True,
    )


def _option(option_id: int, definition_id: int, value: str) -> Any:
    return spec_service.DictionaryOption(
        id=option_id, characteristic_id=definition_id, value=value
    )


class Counter:
    def __init__(self, value: Any) -> None:
        self.value = value
        self.calls = 0
        self.arguments: list[Any] = []

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        self.arguments.append(args[1] if len(args) > 1 else None)
        return self.value


@pytest.fixture()
def editor(monkeypatch: pytest.MonkeyPatch) -> tuple[Db, Counter, Counter]:
    """Admin editor wired to counting *uncached* loaders."""
    definitions = Counter(
        {1: [_definition(10, "socket"), _definition(11, "length")], 2: []}
    )
    options = Counter({10: [_option(100, 10, "AM5"), _option(101, 10, "AM4")], 11: []})
    monkeypatch.setattr(spec_service, "load_definitions", definitions)
    monkeypatch.setattr(spec_service, "load_options", options)
    db = Db({1: Category(1), 2: Category(2, "Процессоры")})
    return db, definitions, options


def test_the_admin_editor_reads_the_dictionary_through_the_cache(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, definitions, options = editor

    first = product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]
    second = product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]

    # `cached_definitions_for_category()` and `cached_options()` are the wrappers
    # in the production path, so the uncached loaders run once each.
    assert definitions.calls == 1
    assert options.calls == 1
    assert first == second
    assert [field.code for field in first.fields] == ["socket", "length"]
    # The dictionary really came through the cache, not from the loader.
    assert any(
        key.startswith("pcbuilder:cache:v1:spec.options:") for key in fake_redis.store
    )
    assert any(
        key.startswith("pcbuilder:cache:v1:spec.definitions:")
        for key in fake_redis.store
    )


def test_different_categories_have_distinct_dictionary_keys(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, _definitions, options = editor

    product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]
    product_admin_service.characteristic_definitions(db, 2)  # type: ignore[arg-type]

    # Category 2 has no definitions, so no new dictionary entry is requested; the
    # definition cache still has one entry per category id.
    definition_keys = [
        key
        for key in fake_redis.store
        if key.startswith("pcbuilder:cache:v1:spec.definitions:")
    ]
    assert len(definition_keys) == 2
    assert options.calls == 1


def test_the_response_contract_and_option_order_are_unchanged(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, _definitions, _options = editor

    result = product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]

    assert isinstance(result, CharacteristicDefinitionsOut)
    payload = result.model_dump()
    assert set(payload) == {"category_id", "category_name", "fields"}
    assert payload["category_id"] == 1
    assert payload["category_name"] == "Видеокарты"
    socket_field = payload["fields"][0]
    assert set(socket_field) == {
        "id",
        "code",
        "name",
        "data_type",
        "editor",
        "unit",
        "sort_order",
        "is_required",
        "show_in_short",
        "show_in_details",
        "options",
        "limits",
    }
    # The dictionary order is preserved exactly (AM5 before AM4).
    assert [option["value"] for option in socket_field["options"]] == ["AM5", "AM4"]
    assert [option["option_id"] for option in socket_field["options"]] == [100, 101]


def test_an_unknown_category_is_still_rejected(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, definitions, options = editor

    with pytest.raises(product_admin_service.InvalidInputError):
        product_admin_service.characteristic_definitions(db, 99)  # type: ignore[arg-type]
    assert definitions.calls == 0
    assert options.calls == 0


def test_product_writes_keep_using_fresh_postgresql_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Write-time validation must never read the cached dictionary."""
    definitions = Counter([])
    options = Counter({})
    monkeypatch.setattr(spec_service, "definitions_for_category", definitions)
    monkeypatch.setattr(spec_service, "load_options", options)

    for _ in range(2):
        spec_service.validate_values(object(), 1, (), require_complete=False)  # type: ignore[arg-type]

    assert definitions.calls == 2
    assert options.calls == 2


def test_a_new_option_invalidates_the_cached_dictionary_after_commit(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, _definitions, options = editor
    product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]
    assert options.calls == 1

    # A product write inserted a dictionary row and the transaction committed.
    session = FakeSession()
    cache_invalidation.product_options_changed(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]

    options.value = {
        10: [
            _option(100, 10, "AM5"),
            _option(101, 10, "AM4"),
            _option(102, 10, "LGA1700"),
        ],
        11: [],
    }
    refreshed = product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]

    assert options.calls == 2
    assert [option.value for option in refreshed.fields[0].options] == [
        "AM5",
        "AM4",
        "LGA1700",
    ]


def test_a_rolled_back_option_insertion_publishes_no_invalidation(
    fake_redis: FakeRedis, editor: tuple[Db, Counter, Counter]
) -> None:
    db, _definitions, options = editor
    product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]
    before = {
        key: value
        for key, value in fake_redis.store.items()
        if key.startswith("pcbuilder:cache:v1:gen:spec")
    }
    assert before

    session = FakeSession()
    cache_invalidation.product_options_changed(session)  # type: ignore[arg-type]
    session.rollback_outer()  # type: ignore[arg-type]

    after = {
        key: value
        for key, value in fake_redis.store.items()
        if key.startswith("pcbuilder:cache:v1:gen:spec")
    }
    assert after == before
    product_admin_service.characteristic_definitions(db, 1)  # type: ignore[arg-type]
    assert options.calls == 1, "a rolled back write must keep the previous entry"


def test_the_admin_endpoint_stays_behind_the_administrator_dependency(
    fake_redis: FakeRedis,
) -> None:
    """The cache never authorizes: the route keeps its database-backed dependency."""
    from app.api import deps
    from app.api.admin import products as product_routes

    class Viewer:
        role = "user"
        status = "active"

    with pytest.raises(HTTPException) as forbidden:
        deps.get_current_admin(Viewer())  # type: ignore[arg-type]
    assert forbidden.value.status_code == 403
    # A rejected caller never reaches a cache scope.
    assert cache.metrics.snapshot() == {}
    assert fake_redis.calls == []

    # The route still declares the administrator dependency it had before.
    import inspect

    signature = inspect.signature(
        product_routes.get_characteristic_definitions
    ).parameters
    assert "admin" in signature
    assert signature["admin"].annotation is deps.AdminUserDep
