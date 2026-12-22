"""`find_admin_events` — permitted administrative journal entries."""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    EventFilters,
    EventRow,
    EventSet,
    Evidence,
    Page,
    ToolResult,
)
from app.services import event_service


def _summary(event: object) -> str:
    event_type = getattr(event, "event_type", "") or ""
    reason = getattr(event, "reason", None)
    return f"{event_type}: {reason}" if reason else str(event_type)


def find_admin_events(
    ctx: RunContext[BAODeps],
    filters: EventFilters | None = None,
    page: Page | None = None,
) -> ToolResult[EventSet]:
    """Find journal entries by period, actor, category, outcome, type or target."""
    deps = ctx.deps
    require_capability(deps.admin, "events.read")
    deps.note_tool_call("find_admin_events")
    filters = filters or EventFilters()
    page = page or Page()

    with deps.db_session() as db:
        categories, outcomes, event_types = event_service.filter_options(db)
        unknown: list[str] = []
        if filters.category and categories and filters.category not in categories:
            unknown.append("category")
        if filters.outcome and outcomes and filters.outcome not in outcomes:
            unknown.append("outcome")
        if filters.event_type and event_types and filters.event_type not in event_types:
            unknown.append("event_type")
        if unknown:
            return ToolResult[EventSet](
                status="needs_input",
                missing_fields=unknown,
                warnings=[
                    f"allowed_categories: {categories}",
                    f"allowed_outcomes: {outcomes}",
                ],
                applied_filters={
                    "category": filters.category,
                    "outcome": filters.outcome,
                },
            )
        events, total = event_service.list_events(
            db,
            page=page.page,
            page_size=page.page_size,
            q=filters.q,
            category=filters.category,
            outcome=filters.outcome,
            event_type=filters.event_type,
            actor_user_id=filters.actor_user_id,
            target_type=filters.target_type,
            target_id=filters.target_id,
            date_from=filters.date_from,
            date_to=filters.date_to,
        )
        actors = event_service.actor_usernames(
            db, [event.actor_user_id for event in events]
        )

    data = EventSet(
        items=[
            EventRow(
                event_id=event.id,
                created_at=event.occurred_at,
                category=event.category,
                event_type=event.event_type,
                outcome=event.outcome,
                actor=actors.get(event.actor_user_id) if event.actor_user_id else None,
                target_type=event.target_type,
                target_id=event.target_id,
                summary=_summary(event),
            )
            for event in events
        ],
        total=total,
        page=page.page,
        page_size=page.page_size,
        total_pages=max(1, (total + page.page_size - 1) // page.page_size),
    )
    applied = {
        "q": filters.q,
        "category": filters.category,
        "outcome": filters.outcome,
        "event_type": filters.event_type,
        "actor_user_id": filters.actor_user_id,
        "target_type": filters.target_type,
        "target_id": filters.target_id,
        "date_from": filters.date_from.isoformat() if filters.date_from else None,
        "date_to": filters.date_to.isoformat() if filters.date_to else None,
        "page": page.page,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="event_set", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    return ToolResult[EventSet](
        status="ok" if data.items else "empty",
        data=data,
        refs=[ref],
        evidence=[Evidence(source="event_service", at=datetime.now(UTC))],
        applied_filters=applied,
        next_page=page.page + 1 if data.total_pages > page.page else None,
    )


__all__ = ["find_admin_events"]
