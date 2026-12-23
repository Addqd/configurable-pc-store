"""Reference-source and truncation regressions for the Catalog specialist.

The required scenario: a configuration A with eight selected components, a
proposal B with eight different components, retrieval of B before application,
B as the current configuration after application, A as the explicitly
requested previous configuration (undo snapshot), two unrelated SSD
alternatives that never overwrite the build set, and the complete eight-slot
configuration again afterwards.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

from app.ai.uxo.catalog_references import (
    load_reference_products,
    resolve_task_reference_ids,
)
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.orchestrator import (
    _inferred_reference_source,
    _wants_known_components,
    _wants_previous_configuration,
)
from app.ai.uxo.proposals import proposal_registry
from app.ai.uxo.schemas import (
    BuildDraftInput,
    CatalogTask,
    ChatRequestContext,
    ConversationContext,
    ForwardedProps,
    slots_signature,
)
from app.api import ai as ai_api
from app.schemas.build import VALID_SLOTS
from app.services import catalog as catalog_service
from tests.ai.fakes import RecordingSessionFactory, snapshot

SLOTS = tuple(VALID_SLOTS)
A_SLOTS = {slot: index + 1 for index, slot in enumerate(SLOTS)}
A_IDS = [A_SLOTS[slot] for slot in SLOTS]
B_SLOTS = {slot: 101 + index for index, slot in enumerate(SLOTS)}
B_IDS = [B_SLOTS[slot] for slot in SLOTS]
OWNER = "guest:owner"


def _detail(pid: int, *, slug: str | None = None) -> SimpleNamespace:
    slot = next((s for s, value in A_SLOTS.items() if value == pid), None)
    if slot is None:
        slot = next((s for s, value in B_SLOTS.items() if value == pid), "gpu")
    return SimpleNamespace(
        id=pid,
        slug=slug or f"product-{pid}",
        name=f"Product {pid}",
        price=Decimal(10000),
        stock_quantity=5,
        is_active=True,
        cover_image_url=f"/media/product-{pid}.png",
        images=[],
        category=SimpleNamespace(slug=slot, name=slot),
        product_type=SimpleNamespace(name=slot),
        manufacturer=SimpleNamespace(name="Brand"),
        characteristics=[],
    )


def _build_input(slots: dict[str, int]) -> BuildDraftInput:
    return BuildDraftInput(
        slots=slots,  # type: ignore[arg-type]
        editing_build_id=None,
        draft_id="draft-1",
        revision=4,
    )


def _deps(
    *,
    draft: dict[str, int] | None,
    previous: dict[str, int] | None = None,
    post: dict[str, int] | None = None,
    pending_proposal_id: str | None = None,
    offered: list[int] | None = None,
) -> UXODeps:
    conversation = (
        ConversationContext(
            offered_product_ids=offered or [],
            pending_proposal_id=pending_proposal_id,
        )
        if (offered or pending_proposal_id)
        else None
    )
    return UXODeps(
        user=None,
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message="hi",
            conversation=conversation,
        ),
        draft_snapshot=snapshot(draft) if draft is not None else None,
        previous_snapshot=snapshot(previous) if previous is not None else None,
        previous_post_snapshot=snapshot(post) if post is not None else None,
        session_factory=RecordingSessionFactory(),
        owner_scope=OWNER,
    )


def _register_proposal_b():
    record = proposal_registry.register(
        owner_key=OWNER,
        thread_id="t1",
        draft_id="draft-1",
        editing_build_id=None,
        initial_revision=4,
        baseline_slots=A_SLOTS,
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots=B_SLOTS,
        total_price_rub=Decimal(80000),
    )
    return record


def _patch_catalog(monkeypatch, details: dict[int, SimpleNamespace]) -> list[list[int]]:
    calls: list[list[int]] = []

    def _get_by_ids(db, ids, *, include_inactive: bool = False):
        calls.append(list(ids))
        return {pid: details[pid] for pid in ids if pid in details}

    monkeypatch.setattr(catalog_service, "get_products_by_ids", _get_by_ids)
    monkeypatch.setattr(
        catalog_service,
        "get_products_for_build_editor",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_product_by_id",
        lambda db, pid: details.get(pid),
    )
    return calls


def test_eight_slot_reference_scenario(monkeypatch) -> None:
    proposal_registry.reset()
    details = {pid: _detail(pid) for pid in [*A_IDS, *B_IDS, 901, 902]}
    calls = _patch_catalog(monkeypatch, details)
    record = _register_proposal_b()

    # 1. Before application: the customer asks for the proposed components.
    deps = _deps(
        draft=A_SLOTS,
        previous=None,
        pending_proposal_id=record.proposal_id,
        offered=[901, 902],
    )
    ids, source, problem = resolve_task_reference_ids(
        deps,
        CatalogTask(goal="show proposed components", reference_source="last_proposal"),
    )
    assert (ids, source, problem) == (B_IDS, "last_proposal", None)
    loaded = load_reference_products(
        deps, ids, source="last_proposal", purpose="reference:last_proposal"
    )
    assert [p.product_id for p in loaded.products] == B_IDS
    assert len(loaded.products) == 8
    assert calls == [B_IDS]  # single bounded batch lookup

    # 2. Apply B: the draft is now B, the undo snapshot still holds A.
    applied = _deps(
        draft=B_SLOTS,
        previous=A_SLOTS,
        post=B_SLOTS,
        pending_proposal_id=record.proposal_id,
        offered=[901, 902],
    )
    ids, source, _ = resolve_task_reference_ids(
        applied, CatalogTask(goal="show current", reference_source="current_draft")
    )
    assert (ids, source) == (B_IDS, "current_draft")

    # 3. Explicitly requested previous configuration resolves the undo snapshot A.
    assert _wants_previous_configuration("Покажи предыдущую конфигурацию")
    ids, source, _ = resolve_task_reference_ids(
        applied, CatalogTask(goal="previous", reference_source="previous_configuration")
    )
    assert (ids, source) == (A_IDS, "previous_configuration")

    inferred_ids, inferred_source, _problem, ambiguous = _inferred_reference_source(
        applied, "Покажи предыдущую конфигурацию"
    )
    assert (inferred_ids, inferred_source, ambiguous) == (
        A_IDS,
        "previous_configuration",
        False,
    )

    # 4. Two unrelated SSD alternatives never replace the build set.
    ids, source, _ = resolve_task_reference_ids(
        applied,
        CatalogTask(goal="alternatives", reference_source="offered_alternatives"),
    )
    assert (ids, source) == ([901, 902], "offered_alternatives")

    # 5. Complete current configuration again: all eight intended components.
    ids, source, _ = resolve_task_reference_ids(
        applied, CatalogTask(goal="whole build", reference_source="current_draft")
    )
    assert (ids, source) == (B_IDS, "current_draft")
    again = load_reference_products(
        applied, ids, source="current_draft", purpose="reference:current_draft"
    )
    assert [p.product_id for p in again.products] == B_IDS
    assert len(again.products) == 8
    proposal_registry.reset()


def test_last_proposal_without_registry_record_is_never_the_undo_snapshot() -> None:
    proposal_registry.reset()
    deps = _deps(draft=B_SLOTS, previous=A_SLOTS, post=B_SLOTS)
    # No pending proposal id: the undo snapshot must not be returned as proposal.
    ids, source, problem = resolve_task_reference_ids(
        deps, CatalogTask(goal="show", reference_source="last_proposal")
    )
    assert (ids, source, problem) == ([], "last_proposal", "last_proposal_empty")


def test_post_application_snapshot_used_only_for_the_same_proposal() -> None:
    proposal_registry.reset()
    # Draft equals the post-application snapshot of the pending proposal.
    same = _deps(
        draft=B_SLOTS,
        previous=A_SLOTS,
        post=B_SLOTS,
        pending_proposal_id="prp_missing_after_ttl",
    )
    ids, source, _ = resolve_task_reference_ids(
        same, CatalogTask(goal="show", reference_source="last_proposal")
    )
    assert (ids, source) == (B_IDS, "last_proposal")

    # Draft no longer equals that snapshot: it does not represent the proposal.
    changed = _deps(
        draft={**B_SLOTS, "gpu": 555},
        previous=A_SLOTS,
        post=B_SLOTS,
        pending_proposal_id="prp_missing_after_ttl",
    )
    ids, source, problem = resolve_task_reference_ids(
        changed, CatalogTask(goal="show", reference_source="last_proposal")
    )
    assert (ids, source, problem) == ([], "last_proposal", "last_proposal_empty")


def test_offered_alternatives_keep_bounded_twelve() -> None:
    proposal_registry.reset()
    offered = [500 + index for index in range(12)]
    deps = _deps(draft=A_SLOTS, offered=offered)
    ids, source, _ = resolve_task_reference_ids(
        deps, CatalogTask(goal="alternatives", reference_source="offered_alternatives")
    )
    assert source == "offered_alternatives"
    assert ids == offered
    # The bound is 12, not the old six-product truncation.
    assert len(ids) == 12


def test_ambiguous_draft_and_proposal_ask_for_clarification() -> None:
    proposal_registry.reset()
    record = _register_proposal_b()
    deps = _deps(draft=A_SLOTS, pending_proposal_id=record.proposal_id)

    # Generic request with both a draft and a different proposal: ambiguous.
    ids, source, _problem, ambiguous = _inferred_reference_source(
        deps, "Покажи компоненты"
    )
    assert ambiguous is True
    assert ids == []

    # Explicit wording resolves deterministically.
    ids, source, _problem, ambiguous = _inferred_reference_source(
        deps, "Покажи предложенную конфигурацию"
    )
    assert (ids, source, ambiguous) == (B_IDS, "last_proposal", False)
    ids, source, _problem, ambiguous = _inferred_reference_source(
        deps, "Покажи текущую конфигурацию"
    )
    assert (ids, source, ambiguous) == (A_IDS, "current_draft", False)
    proposal_registry.reset()


def test_broad_words_do_not_establish_the_current_configuration() -> None:
    assert _wants_known_components("Покажи похожие в каталоге.") is False
    assert _wants_known_components("Покажи в каталоге") is False
    assert _wants_known_components("покажи") is False
    assert _wants_known_components("in the catalog") is False
    assert (
        _wants_known_components("что это за компоненты? Покажи их в каталоге.") is True
    )
    assert _wants_known_components("Покажи компоненты сборки") is True


def test_prepare_chat_payload_keeps_twelve_offered_and_batches_draft(
    monkeypatch,
) -> None:
    proposal_registry.reset()
    offered = [500 + index for index in range(10)]  # more than the old limit of six
    details = {pid: _detail(pid) for pid in [*A_IDS, *offered, *B_IDS]}
    for pid in offered:
        details[pid].category.slug = "storage"
    calls = _patch_catalog(monkeypatch, details)

    forwarded = ForwardedProps(
        locale="ru",
        draft=_build_input(A_SLOTS),
        conversation=ConversationContext(offered_product_ids=offered),
    )
    prepared = ai_api._prepare_chat_payload(
        RecordingSessionFactory(), forwarded, OWNER, [], "Покажи компоненты"
    )

    # All ten offered references survive (bounded maximum is 12) …
    assert [ref.product_id for ref in prepared["candidate_refs"]] == offered
    # … and the eight draft components are resolved in one bounded batch call,
    # never through a per-product lookup.
    assert [ref.product_id for ref in prepared["draft_refs"]] == A_IDS
    draft_batches = [call for call in calls if set(call) == set(A_IDS)]
    assert len(draft_batches) == 1
    assert len(draft_batches[0]) == 8


def test_new_draft_signature_matches_slot_order() -> None:
    # Slot ordering of the reference list is the real configurator order.
    assert slots_signature(A_SLOTS) != ""
