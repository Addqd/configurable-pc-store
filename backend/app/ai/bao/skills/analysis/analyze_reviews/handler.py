"""`analyze_reviews` — ratings, recurring themes and unanswered reviews.

Counts come from the deterministic analytic aggregate over the full filter; themes
come from a bounded sample with the sample size stated and every theme backed by
the ids of the reviews that mention it.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    Evidence,
    ReviewAnalysis,
    ReviewFilters,
    ReviewGroup,
    ReviewGrouping,
    ReviewTheme,
    ToolResult,
)
from app.services import analytics_service, review_admin_service

# Deterministic theme vocabulary; a review mentioning several words of one theme
# is counted once for that theme.
THEMES: dict[str, tuple[str, ...]] = {
    "noise": ("шум", "громк", "noise", "loud"),
    "temperature": ("нагрев", "греет", "горяч", "температур", "heat", "hot"),
    "price": ("цена", "дорог", "дешев", "price", "expensive", "cheap"),
    "defects": ("брак", "дефект", "слом", "не работает", "defect", "faulty"),
    "delivery": ("доставк", "упаковк", "курьер", "delivery", "packaging"),
    "quality": ("качеств", "надёж", "надеж", "quality", "build"),
    "compatibility": ("совмест", "подошл", "подходит", "compatible"),
}

MAX_SAMPLE_LIMIT = 50
MAX_SAMPLE_LIMIT_SOFT = 200


def _matches_theme(text: str, words: tuple[str, ...]) -> bool:
    lowered = text.casefold()
    return any(word in lowered for word in words)


def analyze_reviews(
    ctx: RunContext[BAODeps],
    filters: ReviewFilters | None = None,
    group_by: ReviewGrouping = "theme",
    sample_limit: int = 20,
) -> ToolResult[ReviewAnalysis]:
    """Summarise ratings, recurring themes and reviews without a shop reply."""
    deps = ctx.deps
    require_capability(deps.admin, "reviews.read")
    deps.note_tool_call("analyze_reviews")
    filters = filters or ReviewFilters()
    limit = max(1, min(MAX_SAMPLE_LIMIT, int(sample_limit or 20)))
    limitations: list[str] = []
    if sample_limit and sample_limit > MAX_SAMPLE_LIMIT:
        limitations.append(f"sample limited to the first {MAX_SAMPLE_LIMIT} reviews")
    if filters.status == "all":
        limitations.append(
            "the analytic rating aggregate covers published reviews only; the selection includes hidden ones"
        )

    with deps.db_session() as db:
        page = review_admin_service.list_reviews(
            db,
            product_id=filters.product_id,
            page=1,
            page_size=limit,
            q=filters.q,
            status=filters.status,
            source=filters.source,
            min_rating=filters.min_rating,
            max_rating=filters.max_rating,
            date_from=filters.date_from,
            date_to=filters.date_to,
            has_reply=filters.has_reply,
            sort=filters.sort,
        )
        unreplied_page = review_admin_service.list_reviews(
            db,
            product_id=filters.product_id,
            page=1,
            page_size=1,
            q=filters.q,
            status=filters.status,
            source=filters.source,
            min_rating=filters.min_rating,
            max_rating=filters.max_rating,
            date_from=filters.date_from,
            date_to=filters.date_to,
            has_reply=False,
        )
        analytic = analytics_service.admin_report(
            db,
            sections=["reviews"],
            date_from=filters.date_from,
            date_to=filters.date_to,
            product_ids=[filters.product_id] if filters.product_id else [],
        )
    items = page.items
    groups: list[ReviewGroup] = []
    themes: list[ReviewTheme] = []
    themes_counted: dict[str, list[int]] = {}
    if group_by == "theme" or group_by == "rating":
        for theme, words in THEMES.items():
            ids = [item.id for item in items if _matches_theme(item.body, words)]
            if ids:
                themes_counted[theme] = ids
        themes = [
            ReviewTheme(theme=theme, review_count=len(ids), review_ids=ids)
            for theme, ids in sorted(
                themes_counted.items(), key=lambda pair: -len(pair[1])
            )
        ]
    if group_by == "rating":
        counts: dict[int, int] = {}
        for item in items:
            counts[item.rating] = counts.get(item.rating, 0) + 1
        groups = [
            ReviewGroup(key=str(rating), label=f"{rating}/5", count=count)
            for rating, count in sorted(counts.items())
        ]
    elif group_by == "product":
        by_product: dict[str, int] = {}
        for item in items:
            by_product[item.product_name] = by_product.get(item.product_name, 0) + 1
        groups = [
            ReviewGroup(key=name, label=name, count=count)
            for name, count in sorted(by_product.items(), key=lambda pair: -pair[1])
        ]
    elif group_by == "unanswered":
        groups = [
            ReviewGroup(
                key="unanswered",
                label="unanswered",
                count=unreplied_page.total,
            )
        ]

    analytic_data: dict[str, object] = {}
    sections = analytic.get("sections") or []
    if sections and sections[0].get("status") == "ok":
        analytic_data = sections[0].get("data") or {}
    average_rating: float | None = None
    raw_average = analytic_data.get("average_rating")
    if isinstance(raw_average, (int, float)):
        average_rating = float(raw_average)
    if average_rating is None and items:
        average_rating = round(sum(item.rating for item in items) / len(items), 2)
        limitations.append("average rating calculated over the sample only")

    data = ReviewAnalysis(
        filters=filters,
        grouping=group_by,
        total_matched=page.total,
        sample_size=len(items),
        average_rating=average_rating,
        groups=groups,
        themes=themes,
        unreplied_count=unreplied_page.total,
        limitations=limitations,
    )
    applied = {
        "product_id": filters.product_id,
        "status": filters.status,
        "source": filters.source,
        "min_rating": filters.min_rating,
        "max_rating": filters.max_rating,
        "date_from": filters.date_from.isoformat() if filters.date_from else None,
        "date_to": filters.date_to.isoformat() if filters.date_to else None,
        "has_reply": filters.has_reply,
        "group_by": group_by,
        "sample_limit": limit,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="review_analysis", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[ReviewAnalysis](
        status="ok" if items else "empty",
        data=data,
        refs=[ref],
        evidence=[
            Evidence(
                source="review_admin_service+analytics_service", at=datetime.now(UTC)
            )
        ],
        applied_filters=applied,
        warnings=limitations,
    )


__all__ = ["THEMES", "analyze_reviews", "re"]
