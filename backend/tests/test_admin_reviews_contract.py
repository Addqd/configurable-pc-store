"""Contract of the administrative review list filters (no database required).

The list endpoint is the destination of the administrative assistant navigation,
so every filter the assistant may pass must be a real, documented query parameter
that the server applies before pagination.
"""

from __future__ import annotations

from app.main import app

REQUIRED_FILTERS = {
    "review_id",
    "product_id",
    "status",
    "source",
    "q",
    "min_rating",
    "max_rating",
    "date_from",
    "date_to",
    "has_reply",
    "sort",
    "page",
    "page_size",
}


def test_admin_review_list_declares_every_navigation_filter() -> None:
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/admin/reviews"]["get"]
    names = {param["name"] for param in operation["parameters"]}
    missing = REQUIRED_FILTERS - names
    assert not missing, f"missing review filters: {sorted(missing)}"


def test_admin_review_list_uses_the_generated_status_alias() -> None:
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/admin/reviews"]["get"]
    names = {param["name"] for param in operation["parameters"]}
    # The API exposes `status`, never the internal python parameter name.
    assert "status" in names
    assert "status_filter" not in names
