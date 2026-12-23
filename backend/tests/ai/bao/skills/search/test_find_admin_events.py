"""`find_admin_events`: unknown type rejected, target filter carried to the page."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

from app.ai.bao.schemas import EventFilters, Page
from app.ai.bao.skills.search.find_admin_events.handler import find_admin_events
from app.services import event_service
from tests.ai.bao.fakes import ctx, deps


def _event() -> SimpleNamespace:
    return SimpleNamespace(
        id=12,
        occurred_at=datetime(2026, 11, 20, 10, 0, tzinfo=UTC),
        actor_user_id=7,
        category="catalog",
        event_type="catalog.product_updated",
        outcome="success",
        target_type="product",
        target_id=42,
        reason=None,
    )


def test_unknown_event_type_is_rejected_with_allowed_values(monkeypatch) -> None:
    monkeypatch.setattr(
        event_service,
        "filter_options",
        lambda db: (["catalog"], ["success"], ["catalog.product_updated"]),
    )
    result = find_admin_events(
        ctx(deps()), filters=EventFilters(event_type="made.up"), page=Page()
    )
    assert result.status == "needs_input"
    assert result.missing_fields == ["event_type"]


def test_target_filter_is_carried_into_the_page_navigation(monkeypatch) -> None:
    monkeypatch.setattr(
        event_service,
        "filter_options",
        lambda db: (["catalog"], ["success"], ["catalog.product_updated"]),
    )
    monkeypatch.setattr(
        event_service, "list_events", lambda db, **kwargs: ([_event()], 1)
    )
    monkeypatch.setattr(event_service, "actor_usernames", lambda db, ids: {7: "admin"})
    result = find_admin_events(
        ctx(deps()),
        filters=EventFilters(target_type="product", target_id=42, date_from=None),
        page=Page(),
    )
    assert result.status == "ok"
    row = result.data.items[0]
    assert row.target_id == 42
    assert row.actor == "admin"
    assert result.applied_filters["target_id"] == 42
    assert "details" not in result.model_dump_json()
