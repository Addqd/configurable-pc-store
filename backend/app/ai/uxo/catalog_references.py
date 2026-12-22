"""Deterministic product-reference resolution for the Catalog specialist.

A known complete build (current draft, last proposal, offered alternatives,
explicit ids or an owned saved build) is retrieved through ONE bounded batch
catalog lookup — never through model-driven per-product lookups. Sources stay
strictly separate: an unrelated earlier search or offered storage alternative is
never merged into a request about the whole build.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

from app.ai.uxo.guards import StoredCatalogSet
from app.ai.uxo.proposals import proposal_registry
from app.ai.uxo.schemas import CatalogResult, CatalogTask, ProductReference
from app.ai.uxo.skills.catalog.product_search.handler import to_product_reference
from app.schemas.build import VALID_SLOTS
from app.services import build_service
from app.services import catalog as catalog_service

MAX_REFERENCE_IDS = 12

ReferenceSource = str


def dedupe_ids(ids: Sequence[int]) -> list[int]:
    """Deduplicate ids preserving the intended slot/display order."""
    seen: set[int] = set()
    result: list[int] = []
    for pid in ids:
        if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
            continue
        if pid in seen:
            continue
        seen.add(pid)
        result.append(pid)
    return result


def _slot_ordered(values: dict[str, int | None]) -> list[int]:
    ordered: list[int] = []
    for slot in VALID_SLOTS:
        pid = values.get(slot)
        if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0:
            ordered.append(pid)
    return dedupe_ids(ordered)


def _draft_ids(deps: Any) -> list[int]:
    snapshot = getattr(deps, "draft_snapshot", None)
    if snapshot is None:
        return []
    return _slot_ordered(snapshot.slots.as_dict())


def _last_proposal_ids(deps: Any) -> list[int]:
    """Most recent proposed configuration of THIS owner, never the undo snapshot.

    Resolution order: the proposal produced in the current run, then the
    owner-scoped registry record identified through `pending_proposal_id` (which
    works before the proposal is applied), then a validated post-application
    snapshot only when it still represents the same intended proposal (the
    configurator currently holds exactly that configuration).
    `previous_snapshot` is the configuration BEFORE application (the undo
    snapshot) and is never used as the last proposal.
    """
    results = getattr(deps, "results", None)
    if results is not None:
        proposal = results.get("builder", "build_proposal")
        items = getattr(proposal, "items", None)
        if items:
            by_slot: dict[str, int | None] = {}
            for item in items:
                pid = getattr(item, "product_id", None)
                slot = getattr(item, "slot", None)
                if isinstance(slot, str) and isinstance(pid, int) and pid > 0:
                    by_slot[slot] = pid
            ordered = _slot_ordered(by_slot)
            if ordered:
                return ordered
    context = getattr(deps, "request_context", None)
    conversation = getattr(context, "conversation", None)
    pending_id = getattr(conversation, "pending_proposal_id", None)
    owner_scope = getattr(deps, "owner_scope", None)
    if isinstance(pending_id, str) and pending_id and owner_scope:
        record = proposal_registry.get(pending_id, owner_scope)
        if record is not None:
            ordered = _slot_ordered(record.target_slots)
            if ordered:
                return ordered
    # Applied proposal post snapshot: accepted only when the live draft equals
    # that post-application configuration (same intended proposal).
    post = getattr(deps, "previous_post_snapshot", None)
    draft = getattr(deps, "draft_snapshot", None)
    if (
        isinstance(pending_id, str)
        and pending_id
        and post is not None
        and draft is not None
        and draft.slots.as_dict() == post.slots.as_dict()
    ):
        ordered = _slot_ordered(post.slots.as_dict())
        if ordered:
            return ordered
    return []


def _previous_configuration_ids(deps: Any) -> list[int]:
    """Configuration the customer had BEFORE the applied proposal (undo snapshot)."""
    previous = getattr(deps, "previous_snapshot", None)
    if previous is None:
        return []
    return _slot_ordered(previous.slots.as_dict())


def _offered_ids(deps: Any) -> list[int]:
    context = getattr(deps, "request_context", None)
    conversation = getattr(context, "conversation", None)
    if conversation is None:
        return []
    return dedupe_ids(conversation.offered_product_ids)


def _saved_build_ids(
    deps: Any, saved_build_id: int | None
) -> tuple[list[int], str | None]:
    if saved_build_id is None:
        return [], "saved_build_id_required"
    if (
        not getattr(deps, "is_authenticated", False)
        or getattr(deps, "user_id", None) is None
    ):
        return [], "saved_build_auth_required"
    with deps.session_deps() as scoped:
        build = build_service.get_build(scoped.db, saved_build_id, deps.user_id)
        if build is None:
            return [], "saved_build_not_found"
        by_slot: dict[str, int | None] = {}
        for item in build.items:
            slot = getattr(item, "slot", None)
            pid = getattr(item, "product_id", None)
            if isinstance(slot, str) and isinstance(pid, int) and pid > 0:
                by_slot[slot] = pid
    return _slot_ordered(by_slot), None


def resolve_task_reference_ids(
    deps: Any, task: CatalogTask
) -> tuple[list[int], ReferenceSource, str | None]:
    """Resolve the intended product-reference source without ambiguity.

    Returns `(ids, source, problem_note)`. An empty list with `source == "search"`
    means this is an ordinary catalog search task.
    """
    explicit = dedupe_ids(task.product_ids)[:MAX_REFERENCE_IDS]
    if explicit:
        return explicit, "explicit_ids", None
    source = task.reference_source
    if source == "auto":
        return [], "search", None
    if source == "current_draft":
        ids = _draft_ids(deps)[:MAX_REFERENCE_IDS]
        return ids, "current_draft", (None if ids else "current_draft_empty")
    if source == "last_proposal":
        ids = _last_proposal_ids(deps)[:MAX_REFERENCE_IDS]
        return ids, "last_proposal", (None if ids else "last_proposal_empty")
    if source == "previous_configuration":
        ids = _previous_configuration_ids(deps)[:MAX_REFERENCE_IDS]
        return (
            ids,
            "previous_configuration",
            (None if ids else "previous_configuration_empty"),
        )
    if source == "offered_alternatives":
        ids = _offered_ids(deps)[:MAX_REFERENCE_IDS]
        return (
            ids,
            "offered_alternatives",
            (None if ids else "offered_alternatives_empty"),
        )
    if source == "saved_build":
        ids, problem = _saved_build_ids(deps, task.saved_build_id)
        return ids[:MAX_REFERENCE_IDS], "saved_build", (None if ids else problem)
    return [], "search", None


def load_reference_products(
    deps: Any,
    product_ids: Sequence[int],
    *,
    source: ReferenceSource,
    purpose: str,
    task_text: str = "",
    limit: int = MAX_REFERENCE_IDS,
) -> CatalogResult:
    """Retrieve requested active products in ONE bounded batch lookup.

    Order is preserved, duplicates are removed, and missing/inactive products
    are reported honestly — never fabricated. The verified set is stored
    purposefully for recovery, so a later unrelated search cannot overwrite it.
    """
    if source not in (
        "explicit_ids",
        "current_draft",
        "last_proposal",
        "previous_configuration",
        "offered_alternatives",
        "saved_build",
        "visual_search",
    ):
        source = "explicit_ids"
    ids = dedupe_ids(product_ids)[: max(1, min(MAX_REFERENCE_IDS, int(limit)))]
    notes: list[str] = []
    if not ids:
        result = CatalogResult(
            status="no_results",
            products=[],
            notes=["No verified product references were available for this request"],
            reference_source=source,  # type: ignore[arg-type]
        )
        if getattr(deps, "results", None) is not None:
            deps.results.put_catalog_reference(
                StoredCatalogSet(
                    purpose=purpose,
                    source=source,
                    product_ids=(),
                    products=(),
                    complete=True,
                    missing_ids=(),
                    status="empty",
                    task=task_text[:200],
                )
            )
        return result
    with deps.session_deps() as scoped:
        details = catalog_service.get_products_by_ids(
            scoped.db, ids, include_inactive=True
        )
    active: list[ProductReference] = []
    inactive: list[int] = []
    missing: list[int] = []
    for pid in ids:
        detail = details.get(pid)
        if detail is None:
            missing.append(pid)
            continue
        if not detail.is_active:
            inactive.append(pid)
            continue
        active.append(to_product_reference(detail))
    if inactive:
        notes.append("inactive products: " + ", ".join(str(pid) for pid in inactive))
    if missing:
        notes.append("missing products: " + ", ".join(str(pid) for pid in missing))
    complete = not inactive and not missing
    status: Literal["success", "partial", "no_results"]
    if not active:
        status = "no_results"
        if not notes:
            notes.append("No active catalog products were found")
    elif complete:
        status = "success"
    else:
        status = "partial"
    if complete and active:
        notes.append(f"All {len(active)} components were retrieved in one batch lookup")
    if getattr(deps, "results", None) is not None:
        deps.results.put_catalog_reference(
            StoredCatalogSet(
                purpose=purpose,
                source=source,
                product_ids=tuple(ids),
                products=tuple(active),
                complete=complete,
                missing_ids=(*inactive, *missing),
                status=(
                    "success"
                    if complete and active
                    else ("partial" if active else "empty")
                ),
                task=task_text[:200],
            )
        )
    return CatalogResult(
        status=status,
        products=active,
        notes=notes[:6],
        reference_source=source,  # type: ignore[arg-type]
    )


__all__ = [
    "MAX_REFERENCE_IDS",
    "dedupe_ids",
    "load_reference_products",
    "resolve_task_reference_ids",
]
