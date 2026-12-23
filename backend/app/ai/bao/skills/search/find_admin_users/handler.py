"""`find_admin_users` — minimal permitted designation of one account for navigation.

Contacts are never passed to the model: the HTTP layer extracts them from the
administrator's message locally and registers an owner-scoped `user_lookup` ref
whose payload is the search term. The answer carries only the account id, a
display designation, role and status.
"""

from __future__ import annotations

from datetime import UTC, datetime

from pydantic_ai import RunContext

from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    Evidence,
    Page,
    Ref,
    ToolResult,
    ToolStatus,
    UserMatch,
    UserMatches,
)
from app.services import user_admin_service
from app.services.errors import NotFoundError


def _designation(user: object) -> str:
    display_name = getattr(user, "display_name", None)
    username = getattr(user, "username", None)
    return str(display_name or username or f"#{getattr(user, 'id', '')}")


def find_admin_users(
    ctx: RunContext[BAODeps],
    lookup_ref: Ref,
    page: Page | None = None,
) -> ToolResult[UserMatches]:
    """Find the account referenced by a server-created `user_lookup` ref."""
    deps = ctx.deps
    require_capability(deps.admin, "users.read")
    deps.note_tool_call("find_admin_users")
    page = page or Page()
    record = reference_registry.resolve(lookup_ref, deps.owner_scope)
    if record is None or record.kind != "user_lookup":
        return ToolResult[UserMatches](
            status="unavailable", warnings=["lookup_unavailable"]
        )
    term = str((record.payload or {}).get("term") or "").strip()
    if not term:
        return ToolResult[UserMatches](
            status="needs_input", missing_fields=["user_lookup"]
        )

    with deps.db_session() as db:
        if term.isdigit():
            try:
                user = user_admin_service.get_user(db, int(term))
            except NotFoundError:
                user = None
            if user is not None:
                data = UserMatches(
                    items=[
                        UserMatch(
                            user_id=user.id,
                            display_name=_designation(user),
                            role=user.role,
                            status=user.status,
                        )
                    ],
                    total=1,
                    page=1,
                    page_size=20,
                    total_pages=1,
                    focus_user_id=user.id,
                )
                ref = reference_registry.register(
                    kind="user_matches",
                    owner=deps.owner_scope,
                    payload=data,
                    filters={"q": term},
                ).ref
                return ToolResult[UserMatches](
                    status="ok",
                    data=data,
                    refs=[ref],
                    evidence=[
                        Evidence(source="user_admin_service", at=datetime.now(UTC))
                    ],
                    applied_filters={"q": term},
                )
        users, total = user_admin_service.list_users(
            db, page=page.page, page_size=page.page_size, q=term
        )

    data = UserMatches(
        items=[
            UserMatch(
                user_id=user.id,
                display_name=_designation(user),
                role=user.role,
                status=user.status,
            )
            for user in users
        ],
        total=total,
        page=page.page,
        page_size=page.page_size,
        total_pages=max(1, (total + page.page_size - 1) // page.page_size),
        focus_user_id=users[0].id if total == 1 and users else None,
    )
    ref = reference_registry.register(
        kind="user_matches", owner=deps.owner_scope, payload=data, filters={"q": term}
    ).ref
    status: ToolStatus = "ok" if data.items else "empty"
    if status == "ok" and total > 1:
        status = "needs_choice"
    return ToolResult[UserMatches](
        status=status,
        data=data,
        refs=[ref],
        evidence=[Evidence(source="user_admin_service", at=datetime.now(UTC))],
        applied_filters={"q": term, "page": page.page},
        next_page=page.page + 1 if data.total_pages > page.page else None,
    )


__all__ = ["find_admin_users"]
