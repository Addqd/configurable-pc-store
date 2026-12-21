"""Mapping between typed UXO results and supported AG-UI wire events.

The PydanticAI `AGUIAdapter` owns the actual SSE stream and emits official AG-UI
events (`RUN_STARTED`, `STEP_STARTED`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`,
`RUN_FINISHED`, `RUN_ERROR`). Delegation tools deliver structured payloads through
`TOOL_CALL_RESULT` (`content` = JSON of the typed result). This module is the single
place that maps those typed results to the contextual UI blocks and to an official
`CUSTOM` event payload, so the frontend never has to guess from prose.
"""

from __future__ import annotations

from typing import Any

from app.ai.schemas import (
    AssistantBlock,
    BuilderResult,
    CatalogResult,
    ProductReference,
    ValueResult,
)

# Official AG-UI event type names used by the frontend adapter.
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

# Which delegation tool maps to which visible specialist activity.
TOOL_TO_AGENT: dict[str, str] = {
    "delegate_to_catalog": "catalog",
    "delegate_to_builder": "builder",
    "delegate_to_value": "value",
}

CUSTOM_RESULT_EVENT = "uxo_result"


def agent_for_tool(tool_name: str) -> str | None:
    """Only tools that actually represent a specialist produce an activity row."""
    return TOOL_TO_AGENT.get(tool_name)


def blocks_from_tool_result(tool_name: str, payload: Any) -> list[AssistantBlock]:
    """Convert a validated delegation tool result into truthful UI blocks."""
    blocks: list[AssistantBlock] = []
    if tool_name == "delegate_to_catalog":
        catalog_result = (
            CatalogResult.model_validate(payload)
            if not isinstance(payload, CatalogResult)
            else payload
        )
        if catalog_result.products:
            blocks.append(
                AssistantBlock(kind="products", products=list(catalog_result.products))
            )
        return blocks

    if tool_name == "delegate_to_builder":
        builder_result = (
            BuilderResult.model_validate(payload)
            if not isinstance(payload, BuilderResult)
            else payload
        )
        # An unchanged outcome or an empty change set is never an actionable
        # structured block; the localized sentence is rendered as plain text.
        if builder_result.unchanged:
            return blocks
        if builder_result.build_proposal is not None:
            blocks.append(
                AssistantBlock(
                    kind="build_proposal", build_proposal=builder_result.build_proposal
                )
            )
        elif (
            builder_result.build_changeset is not None
            and builder_result.build_changeset.changes
            and builder_result.build_changeset.outcome == "changes"
        ):
            blocks.append(
                AssistantBlock(
                    kind="build_changeset",
                    build_changeset=builder_result.build_changeset,
                )
            )
        elif (
            builder_result.build_review is not None
            and builder_result.build_review.compatibility is not None
        ):
            blocks.append(
                AssistantBlock(
                    kind="compatibility_report",
                    compatibility_report=builder_result.build_review.compatibility,
                )
            )
        return blocks

    if tool_name == "delegate_to_value":
        value_result = (
            ValueResult.model_validate(payload)
            if not isinstance(payload, ValueResult)
            else payload
        )
        if value_result.product_comparison is not None:
            products = list(value_result.product_comparison.items)
            if products:
                blocks.append(AssistantBlock(kind="products", products=products))
        return blocks

    return blocks


def products_from_blocks(blocks: list[AssistantBlock]) -> list[ProductReference]:
    """Collect de-duplicated product references referenced by renderable blocks."""
    seen: set[int] = set()
    result: list[ProductReference] = []
    for block in blocks:
        for product in block.products:
            if product.product_id not in seen:
                seen.add(product.product_id)
                result.append(product)
        if block.build_proposal is not None:
            for entry in block.build_proposal.items:
                if entry.product is not None and entry.product.product_id not in seen:
                    seen.add(entry.product.product_id)
                    result.append(entry.product)
        if block.build_changeset is not None:
            for change in block.build_changeset.changes:
                for change_product in (change.old_product, change.new_product):
                    if (
                        change_product is not None
                        and change_product.product_id not in seen
                    ):
                        seen.add(change_product.product_id)
                        result.append(change_product)
    return result


def custom_result_event(name: str, value: dict[str, Any]) -> dict[str, Any]:
    """Official AG-UI `CUSTOM` event envelope (type/name/value)."""
    if not isinstance(name, str) or not name:
        raise ValueError("Custom event name is required")
    return {"type": "CUSTOM", "name": name, "value": value}
