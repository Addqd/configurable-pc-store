"""`find_admin_reviews`: filters applied before pagination, permitted actions by source."""

from __future__ import annotations

from app.ai.bao.schemas import Page, ReviewFilters
from app.ai.bao.skills.search.find_admin_reviews.handler import find_admin_reviews
from app.services import review_admin_service
from tests.ai.bao.fakes import ctx, deps, review_row


def _page(items):
    return type(
        "Page",
        (),
        {
            "items": items,
            "total": len(items),
            "page": 1,
            "page_size": 20,
            "total_pages": 1,
        },
    )()


def test_empty_reply_and_hidden_review_are_reported_with_source_actions(
    monkeypatch,
) -> None:
    rows = [review_row(17, source="user", published=False, reply=None)]
    captured: dict[str, object] = {}

    def fake_list(db, **kwargs):
        captured.update(kwargs)
        return _page(rows)

    monkeypatch.setattr(review_admin_service, "list_reviews", fake_list)
    result = find_admin_reviews(
        ctx(deps()),
        filters=ReviewFilters(
            has_reply=False, status="all", min_rating=1, max_rating=2
        ),
        page=Page(),
    )
    assert captured["has_reply"] is False
    assert captured["max_rating"] == 2
    assert result.status == "ok"
    row = result.data.items[0]
    assert row.is_published is False
    assert row.store_reply is None
    assert row.editable_fields == ["is_published", "store_reply", "displayed_at"]


def test_administrative_review_allows_content_fields(monkeypatch) -> None:
    monkeypatch.setattr(
        review_admin_service,
        "list_reviews",
        lambda db, **kwargs: _page([review_row(18, source="admin", reply="Спасибо")]),
    )
    result = find_admin_reviews(
        ctx(deps()), filters=ReviewFilters(source="admin"), page=Page()
    )
    row = result.data.items[0]
    assert "rating" in row.editable_fields
    assert "body" in row.editable_fields
    assert row.store_reply == "Спасибо"


def test_empty_selection_is_empty_not_an_error(monkeypatch) -> None:
    monkeypatch.setattr(
        review_admin_service, "list_reviews", lambda db, **kwargs: _page([])
    )
    result = find_admin_reviews(ctx(deps()), filters=ReviewFilters(), page=Page())
    assert result.status == "empty"
    assert result.data.items == []
