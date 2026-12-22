"""`identify_admin_product_by_image` — recognise an uploaded photo in the admin catalog.

The photograph is used only for recognition: it is taken from the owner-scoped
search attachment store, sent once to the existing DeepSeek vision integration and
released in a `finally` block on success, failure, timeout and cancellation. It is
never published, never stored in the gallery and never kept in the history.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic_ai import Agent, BinaryContent, RunContext
from starlette.concurrency import run_in_threadpool

from app.ai.bao.attachments import attachment_store
from app.ai.bao.authorization import require_capability
from app.ai.bao.dependencies import BAODeps
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    AdminProductCard,
    Evidence,
    ImageMatches,
    ProductFilters,
    Ref,
    ToolResult,
    card_from_summary,
)
from app.ai.shared.image_input import RequestImage
from app.ai.shared.model import default_model_settings, get_deepseek_model
from app.services import product_admin_service
from app.services.errors import ServiceUnavailableError

_RECOGNITION_INSTRUCTIONS = (
    "You examine one photograph of a computer component or peripheral for a store "
    "administrator. Report only visible features and readable markings. Never guess "
    "a capacity, revision, price or specification that is not visible. Return the "
    "brand, the model designation exactly as printed, the kind of product, the "
    "readable markings and the distinguishing visible features."
)

MAX_CANDIDATES = 5


class _VisualClues(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brand: str | None = Field(default=None, max_length=80)
    model: str | None = Field(default=None, max_length=120)
    product_kind: str | None = Field(default=None, max_length=80)
    markings: list[str] = Field(default_factory=list, max_length=12)
    features: list[str] = Field(default_factory=list, max_length=12)
    confidence: Literal["high", "medium", "low"] = "low"


def _tokens(value: str | None) -> list[str]:
    if not value:
        return []
    return [
        token for token in re.split(r"[^0-9a-zA-Zа-яА-Я]+", value.casefold()) if token
    ]


def _lookup_catalog_candidates(
    deps: BAODeps,
    query: str,
    product_kind: str | None,
    filters: ProductFilters,
) -> list[AdminProductCard]:
    """Blocking catalog lookup executed in a worker thread.

    The session is created, used and closed entirely inside this worker: it is
    never opened on the event-loop thread and never shared with another request
    or concurrent task. Only detached, already materialized cards are returned,
    so the caller keeps no ORM state after the session is closed — on success and
    on failure alike.
    """
    term = query.strip()[:120]
    if not term:
        return []
    candidates: list[AdminProductCard] = []
    with deps.db_session() as db:
        listing = product_admin_service.list_products(
            db,
            page=1,
            page_size=MAX_CANDIDATES,
            q=term,
            category=filters.category,
            product_type=filters.product_type,
            manufacturer=filters.manufacturer,
            status=filters.status,
        )
        candidates = [card_from_summary(item) for item in listing.items]
        if not candidates and product_kind:
            fallback = product_admin_service.list_products(
                db,
                page=1,
                page_size=MAX_CANDIDATES,
                q=product_kind[:120],
                category=filters.category,
                status=filters.status,
            )
            candidates = [card_from_summary(item) for item in fallback.items]
    return candidates


async def identify_admin_product_by_image(
    ctx: RunContext[BAODeps],
    image_ref: Ref,
    clues: str | None = None,
    filters: ProductFilters | None = None,
) -> ToolResult[ImageMatches]:
    """Identify a product from an uploaded photograph and return verified candidates."""
    deps = ctx.deps
    require_capability(deps.admin, "catalog.read")
    deps.note_tool_call("identify_admin_product_by_image")
    filters = filters or ProductFilters()
    attachment = attachment_store.get(image_ref, deps.owner_scope, purpose="search")
    if attachment is None:
        return ToolResult[ImageMatches](
            status="unavailable", warnings=["image_unavailable"]
        )
    deps.track_attachment(image_ref)
    timeout = max(5.0, min(30.0, deps.budget.remaining())) if deps.budget else None
    recognized: _VisualClues | None = None
    try:
        image = RequestImage(
            data=attachment.data,
            media_type=attachment.media_type,
            width=attachment.width,
            height=attachment.height,
        )
        model = get_deepseek_model()
        agent: Agent[None, _VisualClues] = Agent(
            model,
            output_type=_VisualClues,
            instructions=_RECOGNITION_INSTRUCTIONS,
            model_settings=default_model_settings(),
            retries=0,
        )
        prompt = (
            "Administrator language: "
            f"{deps.locale}. Describe this photograph for catalog identification."
        )
        if clues:
            prompt += f" Administrator clues: {clues[:300]}"
        result = await agent.run(
            [prompt, BinaryContent(data=image.data, media_type=image.media_type)],
            timeout=timeout,
        )
        recognized = result.output
    except ServiceUnavailableError:
        return ToolResult[ImageMatches](
            status="unavailable", warnings=["vision_unavailable"]
        )
    except Exception:
        return ToolResult[ImageMatches](
            status="unavailable", warnings=["recognition_failed"]
        )
    finally:
        deps.release_attachment(image_ref)

    observed = [
        value
        for value in (
            recognized.brand,
            recognized.model,
            recognized.product_kind,
            *(recognized.markings or []),
            *(recognized.features or []),
        )
        if value
    ]
    query = " ".join(part for part in (recognized.brand, recognized.model) if part) or (
        recognized.product_kind or ""
    )
    candidates: list[AdminProductCard] = []
    if query.strip():
        # Blocking SQLAlchemy work never runs on the event loop: the lookup is
        # executed in a worker thread with its own short-lived session while the
        # vision request itself stays asynchronous.
        candidates = await run_in_threadpool(
            _lookup_catalog_candidates,
            deps,
            query,
            recognized.product_kind,
            filters,
        )

    model_tokens = _tokens(recognized.model)
    brand_tokens = _tokens(recognized.brand)
    exact: list = []
    if recognized.confidence == "high" and model_tokens:
        for card in candidates:
            name_tokens = _tokens(card.name)
            brand_ok = not brand_tokens or all(
                token in _tokens(card.manufacturer_name) for token in brand_tokens
            )
            if brand_ok and all(token in name_tokens for token in model_tokens):
                exact.append(card)
    if len(exact) == 1:
        match_kind: Literal["exact", "candidate", "unknown"] = "exact"
        final = exact
        explanation = "observed markings match one catalog record"
    elif candidates:
        match_kind = "candidate"
        final = candidates
        explanation = "several or partial matches; ask the administrator to choose"
    else:
        match_kind = "unknown"
        final = []
        explanation = "no catalog record matches the visible features"

    data = ImageMatches(
        match_kind=match_kind,
        observed=observed,
        candidates=final,
        explanation=explanation,
    )
    applied = {
        "q": query or None,
        "category": filters.category,
        "status": filters.status,
    }
    applied = {name: value for name, value in applied.items() if value is not None}
    ref = reference_registry.register(
        kind="image_matches", owner=deps.owner_scope, payload=data, filters=applied
    ).ref
    status: Literal["ok", "needs_choice", "empty"] = (
        "ok" if match_kind == "exact" else "needs_choice" if final else "empty"
    )
    return ToolResult[ImageMatches](
        status=status,
        data=data,
        refs=[ref],
        evidence=[
            Evidence(source="vision+product_admin_service", at=datetime.now(UTC))
        ],
        applied_filters=applied,
    )


__all__ = ["identify_admin_product_by_image"]
