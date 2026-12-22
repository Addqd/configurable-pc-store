"""`conversation-management` — bounded, sanitized request context.

History is client-provided and therefore untrusted: it is capped, text-clipped,
stripped of binary content and never allowed to change the owner scope.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from app.ai.uxo.guards import clean_text
from app.ai.uxo.schemas import ChatRequestContext

MAX_MESSAGE_CHARS = 6000
MAX_HISTORY_CHARS = 24000


@dataclass
class HistoryTurn:
    role: str
    content: str


@dataclass
class BoundedContext:
    message: str
    history: list[HistoryTurn] = field(default_factory=list)
    locale: str = "ru"
    owner_scope: str = "guest"
    dropped_messages: int = 0
    has_image_attachment: bool = False


def prepare_context(
    history: list[dict[str, object]],
    request: ChatRequestContext,
    *,
    max_messages: int = 12,
    max_chars: int = MAX_HISTORY_CHARS,
) -> BoundedContext:
    """Sanitize and cap the conversation history for one model run."""
    turns: list[HistoryTurn] = []
    for entry in history:
        role = entry.get("role")
        if role not in ("user", "assistant"):
            continue
        content = entry.get("content")
        if not isinstance(content, str):
            continue
        cleaned = clean_text(content, MAX_MESSAGE_CHARS)
        if not cleaned:
            continue
        turns.append(HistoryTurn(role=str(role), content=cleaned))

    dropped = 0
    if max_messages >= 1 and len(turns) > max_messages:
        dropped = len(turns) - max_messages
        turns = turns[-max_messages:]

    # Keep the newest turns within the total character budget.
    kept: list[HistoryTurn] = []
    used = 0
    for turn in reversed(turns):
        if used + len(turn.content) > max_chars and kept:
            dropped += 1
            continue
        kept.append(turn)
        used += len(turn.content)
    kept.reverse()

    return BoundedContext(
        message=clean_text(request.message, MAX_MESSAGE_CHARS),
        history=kept,
        locale=request.locale,
        owner_scope=request.owner_scope,
        dropped_messages=dropped,
        has_image_attachment=request.has_image_attachment,
    )


def history_for_model(context: BoundedContext) -> list[dict[str, str]]:
    """Neutral message list handed to the model; binary attachments are never included."""
    return [{"role": turn.role, "content": turn.content} for turn in context.history]
