"""Mapping between typed BAO results and the shared AG-UI wire events.

The PydanticAI `AGUIAdapter` owns the SSE stream and the official AG-UI events.
Delegation tools deliver structured payloads through `TOOL_CALL_RESULT`; this
module converts a validated BAO payload into the bounded UI blocks (`products`,
`navigation`, `proposal`) carried by the domain `bao_result` custom event. The
UXO `uxo_result` shape is untouched.
"""

from __future__ import annotations

from typing import Any

from app.ai.bao.schemas import (
    EditResult,
    ImageMatches,
    NavigationAction,
    ProductDetail,
    ProductSet,
    SearchResult,
    ToolResult,
)
from app.ai.shared.stream_events import SUPPORTED_EVENT_TYPES, custom_result_event

CUSTOM_RESULT_EVENT = "bao_result"

TOOL_TO_AGENT: dict[str, str] = {
    "delegate_to_search": "search",
    "delegate_to_analysis": "analysis",
    "delegate_to_editor": "editor",
}


def agent_for_tool(tool_name: str) -> str | None:
    """Only tools that actually invoke a specialist produce an activity row."""
    return TOOL_TO_AGENT.get(tool_name)


def _as_tool_result(payload: Any) -> ToolResult[Any] | None:
    if isinstance(payload, ToolResult):
        return payload
    if isinstance(payload, dict):
        try:
            return ToolResult[Any].model_validate(payload)
        except Exception:
            return None
    return None


def _cards_from(data: Any) -> list[dict[str, Any]]:
    cards: list[dict[str, Any]] = []
    if isinstance(data, SearchResult):
        if data.products is not None:
            cards = [card.model_dump(mode="json") for card in data.products.items]
        elif data.image is not None and isinstance(data.image, ImageMatches):
            cards = [card.model_dump(mode="json") for card in data.image.candidates]
        elif data.product is not None and isinstance(data.product, ProductDetail):
            cards = [data.product.product.model_dump(mode="json")]
    elif isinstance(data, ProductSet):
        cards = [card.model_dump(mode="json") for card in data.items]
    elif isinstance(data, ImageMatches):
        cards = [card.model_dump(mode="json") for card in data.candidates]
    elif isinstance(data, ProductDetail):
        cards = [data.product.model_dump(mode="json")]
    return cards


def blocks_from_tool_result(tool_name: str, payload: Any) -> list[dict[str, Any]]:
    """Convert a validated BAO tool result into truthful UI blocks."""
    result = _as_tool_result(payload)
    if result is None:
        return []
    data = result.data
    if isinstance(data, NavigationAction):
        return [
            {
                "kind": "navigation",
                "destination": data.destination,
                "label_key": data.label_key,
                "params": data.params,
                "state": data.state,
            }
        ]
    if isinstance(data, EditResult):
        if data.proposal is None:
            return []
        return [{"kind": "proposal", **data.proposal.model_dump(mode="json")}]
    if tool_name in (
        "delegate_to_search",
        "find_admin_products",
        "get_admin_product",
        "identify_admin_product_by_image",
    ):
        cards = _cards_from(data)
        if cards:
            return [{"kind": "products", "products": cards}]
    return []


def bao_result_value(run_id: str, blocks: list[dict[str, Any]]) -> dict[str, Any]:
    """Body of the `bao_result` custom event (one run id, stable block ids)."""
    return {"run_id": run_id, "blocks": blocks}


__all__ = [
    "CUSTOM_RESULT_EVENT",
    "SUPPORTED_EVENT_TYPES",
    "TOOL_TO_AGENT",
    "agent_for_tool",
    "bao_result_value",
    "blocks_from_tool_result",
    "custom_result_event",
]
