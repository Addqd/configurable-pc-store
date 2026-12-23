"""Closed set of verified administrative navigation destinations (§8.3).

The model never supplies a URL, an HTTP method or an arbitrary query string. It
chooses a destination from the closed list, and this module validates the typed
parameters the result itself carries. An unsupported filter is reported as
`unavailable` instead of being silently dropped.
"""

from __future__ import annotations

from typing import Any

from app.ai.bao.schemas import Destination, NavigationAction

DESTINATIONS: tuple[Destination, ...] = (
    "products",
    "user",
    "reviews",
    "events",
    "analytics_chart",
    "analytics_report",
)

# Parameters each destination page actually supports and applies.
ALLOWED_PARAMS: dict[str, frozenset[str]] = {
    "products": frozenset(
        {
            "q",
            "product_id",
            "status",
            "page",
            "page_size",
            "category",
            "product_type",
            "manufacturer",
            "sort",
            "product_ids",
        }
    ),
    "user": frozenset({"focus_user_id"}),
    "reviews": frozenset(
        {
            "product_id",
            "focus_review_id",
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
        }
    ),
    "events": frozenset(
        {
            "q",
            "category",
            "outcome",
            "event_type",
            "actor_user_id",
            "target_type",
            "target_id",
            "date_from",
            "date_to",
            "page",
        }
    ),
    "analytics_chart": frozenset(
        {
            "view",
            "product_ids",
            "metric",
            "date_from",
            "date_to",
            "granularity",
            "focus_product_id",
        }
    ),
    "analytics_report": frozenset(
        {
            "view",
            "report",
            "metric",
            "date_from",
            "date_to",
            "base_from",
            "base_to",
            "granularity",
            "category",
            "manufacturer",
            "sort",
            "sections",
            "threshold",
            "product_ids",
            "focus_product_id",
        }
    ),
}

LABEL_KEYS: dict[str, str] = {
    "products": "admin.ai.open_products",
    "user": "admin.ai.open_user",
    "reviews": "admin.ai.open_reviews",
    "events": "admin.ai.open_events",
    "analytics_chart": "admin.ai.open_chart",
    "analytics_report": "admin.ai.open_report",
}

# Values are passed as plain JSON scalars/lists only; no nested objects or code.
_ALLOWED_VALUE_TYPES = (str, int, float, bool, list, type(None))


def _clean_params(
    destination: str, params: dict[str, Any]
) -> tuple[dict[str, Any], list[str]]:
    allowed = ALLOWED_PARAMS[destination]
    cleaned: dict[str, Any] = {}
    rejected: list[str] = []
    for key, value in params.items():
        if key not in allowed:
            rejected.append(key)
            continue
        if not isinstance(value, _ALLOWED_VALUE_TYPES) or isinstance(value, dict):
            rejected.append(key)
            continue
        if isinstance(value, list) and not all(
            isinstance(item, (str, int)) and not isinstance(item, bool)
            for item in value
        ):
            rejected.append(key)
            continue
        if value is None:
            continue
        cleaned[key] = value
    return cleaned, rejected


def build_navigation(
    destination: str,
    params: dict[str, Any] | None = None,
    *,
    title: str | None = None,
) -> NavigationAction:
    """Validate a typed destination and parameters; never build a URL."""
    if destination not in DESTINATIONS:
        return NavigationAction(
            destination="products",
            label_key=LABEL_KEYS["products"],
            params={},
            state="unavailable",
            title=title,
        )
    cleaned, rejected = _clean_params(destination, dict(params or {}))
    label_key = LABEL_KEYS[destination]
    if rejected or not _required_present(destination, cleaned):
        return NavigationAction(
            destination=destination,  # type: ignore[arg-type]
            label_key=label_key,
            params=cleaned,
            state="unavailable",
            title=title,
        )
    return NavigationAction(
        destination=destination,  # type: ignore[arg-type]
        label_key=label_key,
        params=cleaned,
        state="ready",
        title=title,
    )


def _required_present(destination: str, params: dict[str, Any]) -> bool:
    if destination == "products":
        return bool(
            params.get("product_id") or params.get("q") or params.get("product_ids")
        )
    if destination == "user":
        return bool(params.get("focus_user_id"))
    if destination == "reviews":
        return bool(params.get("focus_review_id") or params.get("product_id") or params)
    if destination == "events":
        return True
    if destination in ("analytics_chart", "analytics_report"):
        if params.get("view") not in ("overview", "products"):
            return False
        if params.get("view") == "products":
            return bool(params.get("product_ids") or params.get("focus_product_id"))
        return True
    return False


__all__ = ["ALLOWED_PARAMS", "DESTINATIONS", "LABEL_KEYS", "build_navigation"]
