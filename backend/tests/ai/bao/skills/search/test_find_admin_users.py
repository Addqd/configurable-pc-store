"""`find_admin_users`: one match gives text and focus, two matches never auto-navigate."""

from __future__ import annotations

from types import SimpleNamespace

from app.ai.bao.references import reference_registry
from app.ai.bao.skills.search.find_admin_users.handler import find_admin_users
from app.services import user_admin_service
from tests.ai.bao.fakes import ctx, deps

LOOKUP = {"term": "86"}


def _user(user_id: int, username: str = "buyer") -> SimpleNamespace:
    return SimpleNamespace(
        id=user_id,
        username=username,
        display_name=None,
        email="private@example.test",
        role="user",
        status="active",
    )


def _lookup_ref(deps_value) -> str:
    return reference_registry.register(
        kind="user_lookup", owner=deps_value.owner_scope, payload=LOOKUP
    ).ref


def test_single_match_gives_minimal_designation_and_focus(monkeypatch) -> None:
    monkeypatch.setattr(
        user_admin_service, "get_user", lambda db, user_id: _user(user_id)
    )
    deps_value = deps()
    result = find_admin_users(ctx(deps_value), _lookup_ref(deps_value))
    assert result.status == "ok"
    match = result.data.items[0]
    assert match.user_id == 86
    assert match.display_name == "buyer"
    assert match.user_id == result.data.focus_user_id
    dumped = result.model_dump_json()
    assert "private@example.test" not in dumped


def test_two_matches_require_a_choice_without_auto_navigation(monkeypatch) -> None:
    from app.services.errors import NotFoundError

    def not_found(db, user_id):
        raise NotFoundError("User not found")

    def fake_list(db, **kwargs):
        return [_user(1, "anna"), _user(2, "anton")], 2

    monkeypatch.setattr(user_admin_service, "get_user", not_found)
    monkeypatch.setattr(user_admin_service, "list_users", fake_list)
    deps_value = deps()
    result = find_admin_users(ctx(deps_value), _lookup_ref(deps_value))
    assert result.status == "needs_choice"
    assert result.data.focus_user_id is None
    assert len(result.data.items) == 2


def test_foreign_lookup_reference_is_rejected() -> None:
    foreign = reference_registry.register(
        kind="user_lookup", owner="admin:999", payload=LOOKUP
    )
    result = find_admin_users(ctx(deps()), foreign.ref)
    assert result.status == "unavailable"
