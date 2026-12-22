"""`response-composition` — deterministic ordering and de-duplication of UI blocks."""

from __future__ import annotations

from typing import Any, Literal

from app.ai.uxo.schemas import AssistantBlock, AssistantResponse, ProductReference

MAX_PRODUCTS = 8


def _collect_products(results: list[Any]) -> list[ProductReference]:
    products: list[ProductReference] = []
    seen: set[int] = set()
    for item in results:
        candidates = getattr(item, "products", None) or []
        for product in candidates:
            if isinstance(product, ProductReference) and product.product_id not in seen:
                seen.add(product.product_id)
                products.append(product)
            if len(products) >= MAX_PRODUCTS:
                return products
    return products


def compose_response(text: str, results: list[Any]) -> AssistantResponse:
    """Assemble the final assistant response from validated specialist results.

    Only structured blocks that actually exist are produced: no result means a
    text-only answer without product widgets or a build card.
    """
    blocks: list[AssistantBlock] = []
    referenced: list[int] = []
    activity: list[dict[str, str]] = []
    proposals: list[Any] = []
    changesets: list[Any] = []
    reports: list[Any] = []

    for item in results:
        agent = getattr(item, "agent", None)
        if isinstance(agent, str) and agent in ("catalog", "builder", "value"):
            activity.append({"agent": agent, "state": "completed"})
        proposal = getattr(item, "build_proposal", None)
        if proposal is not None:
            proposals.append(proposal)
        changeset = getattr(item, "build_changeset", None)
        if changeset is not None:
            changesets.append(changeset)
        report = getattr(item, "compatibility", None)
        if report is not None and getattr(report, "overall_status", None):
            reports.append(report)

    if proposals:
        proposal = proposals[0]
        blocks.append(AssistantBlock(kind="build_proposal", build_proposal=proposal))
        for entry in proposal.items:
            if entry.product is not None and entry.product.product_id not in referenced:
                referenced.append(entry.product.product_id)
    if changesets:
        changeset = changesets[0]
        blocks.append(AssistantBlock(kind="build_changeset", build_changeset=changeset))
        for change in changeset.changes:
            for product in (change.old_product, change.new_product):
                if product is not None and product.product_id not in referenced:
                    referenced.append(product.product_id)
    products = _collect_products(results)
    if products:
        blocks.append(AssistantBlock(kind="products", products=products))
        for product in products:
            if product.product_id not in referenced:
                referenced.append(product.product_id)
    if not proposals and not changesets and reports:
        blocks.append(
            AssistantBlock(
                kind="compatibility_report", compatibility_report=reports[-1]
            )
        )

    cleaned = (text or "").strip()[:8000]
    status: Literal["ok", "partial", "error"] = "ok" if cleaned or blocks else "partial"
    return AssistantResponse(
        text=cleaned,
        blocks=blocks[:6],
        referenced_product_ids=referenced[:24],
        activity=[],  # activity is derived from real AG-UI tool events, not here
        status=status,
    )
