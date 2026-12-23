"""Shared AG-UI wire-event vocabulary.

Only the event format lives here. Domain result blocks and their mapping stay in
each domain (`app.ai.uxo.stream_events`, `app.ai.bao.stream_events`).
"""

from __future__ import annotations

from typing import Any

# Official AG-UI event type names used by the frontend adapters.
SUPPORTED_EVENT_TYPES = (
    "RUN_STARTED",
    "RUN_FINISHED",
    "RUN_ERROR",
    "STEP_STARTED",
    "STEP_FINISHED",
    "TEXT_MESSAGE_START",
    "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "TOOL_CALL_RESULT",
    "CUSTOM",
)


def custom_result_event(name: str, value: dict[str, Any]) -> dict[str, Any]:
    """Official AG-UI `CUSTOM` event envelope (type/name/value)."""
    if not isinstance(name, str) or not name:
        raise ValueError("Custom event name is required")
    return {"type": "CUSTOM", "name": name, "value": value}


__all__ = ["SUPPORTED_EVENT_TYPES", "custom_result_event"]
