"""`analyze_reviews`: two mentions in one review count once, sample size is stated."""

from __future__ import annotations

from app.ai.bao.schemas import ReviewFilters
from app.ai.bao.skills.analysis.analyze_reviews.handler import analyze_reviews
from app.services import analytics_service, review_admin_service
from tests.ai.bao.fakes import ctx, deps, review_row


def _page(items, total=None):
    return type(
        "Page",
        (),
        {
            "items": items,
            "total": len(items) if total is None else total,
            "page": 1,
            "page_size": 20,
            "total_pages": 1,
        },
    )()


def test_two_mentions_in_one_review_count_once(monkeypatch) -> None:
    row = review_row(17, body="Очень шумный вентиль, шум слышно даже в простое")
    monkeypatch.setattr(
        review_admin_service, "list_reviews", lambda db, **kwargs: _page([row])
    )
    monkeypatch.setattr(
        analytics_service,
        "admin_report",
        lambda db, **kwargs: {
            "sections": [
                {
                    "section": "reviews",
                    "status": "ok",
                    "data": {"average_rating": 2.0, "review_count": 1},
                }
            ]
        },
    )
    result = analyze_reviews(
        ctx(deps()), filters=ReviewFilters(), group_by="theme", sample_limit=20
    )
    themes = {theme.theme: theme for theme in result.data.themes}
    assert themes["noise"].review_count == 1
    assert themes["noise"].review_ids == [17]
    assert result.data.sample_size == 1


def test_publication_filter_is_kept_and_hidden_scope_is_named(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_list(db, **kwargs):
        captured.update(kwargs)
        return _page([])

    monkeypatch.setattr(review_admin_service, "list_reviews", fake_list)
    monkeypatch.setattr(
        analytics_service,
        "admin_report",
        lambda db, **kwargs: {
            "sections": [{"section": "reviews", "status": "ok", "data": {}}]
        },
    )
    result = analyze_reviews(
        ctx(deps()),
        filters=ReviewFilters(status="unpublished"),
        group_by="unanswered",
        sample_limit=200,
    )
    assert captured["status"] == "unpublished"
    assert any("sample limited" in limitation for limitation in result.data.limitations)
    result_all = analyze_reviews(
        ctx(deps()), filters=ReviewFilters(status="all"), group_by="rating"
    )
    assert any(
        "published reviews only" in limitation
        for limitation in result_all.data.limitations
    )
