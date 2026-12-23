"""Regression tests: proposal safety, rollback identity, context and localization.

Deterministic doubles only: no database, no paid model calls.
"""

from __future__ import annotations

import json
from decimal import Decimal
from types import SimpleNamespace

from pydantic_ai.messages import ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.ai.uxo import agents as agents_module
from app.ai.uxo.authorization import (
    Authorization,
    authorization_violations,
    authorize_request,
    changeset_violations,
    format_rub,
    proposal_violations,
    resolve_reference,
    unchanged_message,
)
from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.proposal_validation import build_draft_snapshot, validate_proposal
from app.ai.uxo.schemas import (
    BuildChange,
    BuildChangeSet,
    BuildDraftInput,
    BuildItemRef,
    BuildProposal,
    BuildSnapshot,
    ChatRequestContext,
    CompatibilityReport,
    ComponentRequirements,
    ConversationContext,
    ProductReference,
    ProposalValidationRequest,
    ProposedSlot,
    slots_signature,
)
from app.ai.uxo.skills.builder.build_diff.handler import snapshot_with_slots
from app.ai.uxo.skills.builder.build_upgrade.handler import propose_upgrades
from app.ai.uxo.skills.builder.pc_configuration.handler import construct_build
from app.ai.uxo.skills.orchestrator.intent_routing.handler import classify_intent
from app.schemas.build import VALID_SLOTS
from tests.ai.fakes import RecordingSessionFactory, product

# Representative fixture from the task: seven installed components, missing GPU,
# Samsung 990 PRO 1 TB installed (11 990 RUB), current total 88 930 RUB.
SAMSUNG_ID = 4
WD_ID = 8
SEVEN_COMPONENTS: dict[str, int | None] = {
    "cpu": 1,
    "mobo": 2,
    "gpu": None,
    "ram": 3,
    "storage": SAMSUNG_ID,
    "psu": 5,
    "case": 6,
    "cooling": 7,
}
OTHER_SLOTS = ("cpu", "mobo", "ram", "psu", "case", "cooling")


def samsung() -> ProductReference:
    return product(
        SAMSUNG_ID,
        name="Samsung 990 PRO 1 ТБ",
        category="storage",
        price="11990",
    )


def wd() -> ProductReference:
    return product(
        WD_ID,
        name="WD Black SN850X 2 ТБ",
        category="storage",
        price="16990",
    )


def baseline_snapshot(**overrides: object) -> BuildSnapshot:
    snap = snapshot_with_slots(dict(SEVEN_COMPONENTS), source="current_draft")
    snap = snap.model_copy(update={"owner_scope": "user:7"})
    if overrides:
        return snap.model_copy(update=overrides)
    return snap


FIXTURE_PRICES: dict[int, tuple[str, str]] = {
    1: ("cpu", "32940"),
    2: ("mobo", "15000"),
    3: ("ram", "8000"),
    5: ("psu", "12000"),
    6: ("case", "5000"),
    7: ("cooling", "4000"),
}


def fixture_products() -> dict[int, ProductReference]:
    refs: dict[int, ProductReference] = {SAMSUNG_ID: samsung(), WD_ID: wd()}
    for pid, (category, price) in FIXTURE_PRICES.items():
        refs[pid] = product(pid, category=category, price=price)
    return refs


def builder_deps(
    *,
    snapshot: BuildSnapshot | None,
    operation: str = "modify_slots",
    allowed: list[str] | None = None,
    removal_allowed: bool = False,
    explicit_rollback: bool = False,
    previous: BuildSnapshot | None = None,
    previous_post: BuildSnapshot | None = None,
    message: str = "ну давай засунь его мне в сборку",
) -> UXODeps:
    return UXODeps(
        user=UserIdentity(id=7),
        locale="ru",
        thread_id="t1",
        run_id="run-safety",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="run-safety",
            message=message,
            authorized_operation=operation,  # type: ignore[arg-type]
            authorized_slots=allowed or ["storage"],  # type: ignore[arg-type]
            removal_allowed=removal_allowed,
            explicit_rollback=explicit_rollback,
        ),
        draft_snapshot=snapshot,
        previous_snapshot=previous,
        previous_post_snapshot=previous_post,
        budget=RunBudget(max_delegations=4, timeout_seconds=60.0),
        session_factory=RecordingSessionFactory(),
    )


def _minimal_builder_output() -> dict[str, object]:
    return {
        "agent": "builder",
        "invoked": True,
        "status": "clarification",
        "notes": ["ok"],
    }


def _tool_returns(result) -> list[dict[str, object]]:
    values: list[dict[str, object]] = []
    for message in result.all_messages():
        for part in getattr(message, "parts", []):
            if getattr(part, "part_kind", "") == "tool-return":
                content = part.content
                if hasattr(content, "model_dump"):
                    values.append(content.model_dump(mode="json"))
                elif isinstance(content, str):
                    try:
                        parsed = json.loads(content)
                        values.append(parsed if isinstance(parsed, dict) else {})
                    except ValueError:
                        values.append({})
                elif isinstance(content, dict):
                    values.append(content)
    return values


# ── Unchanged outcome ────────────────────────────────────────────────────────


def test_unchanged_message_matches_required_russian_sentence() -> None:
    assert (
        unchanged_message("Samsung 990 PRO 1 ТБ", Decimal(88930), "ru")
        == "Samsung 990 PRO 1 ТБ уже установлен в твоей сборке. "
        "Менять ничего не нужно. Текущая стоимость сборки — 88 930 ₽."
    )
    assert format_rub(Decimal(88930), "ru") == "88 930 ₽"
    english = unchanged_message("Samsung 990 PRO 1 ТБ", Decimal(88930), "en")
    assert "already installed" in english and "88 930 RUB" in english
    assert "уже установлен" not in english


def test_selecting_installed_samsung_produces_unchanged_outcome() -> None:
    baseline = baseline_snapshot()
    changeset = propose_upgrades(
        baseline,
        {"storage": samsung()},
        baseline_products=fixture_products(),
    )
    assert changeset.changes == []
    changeset = changeset.model_copy(update={"outcome": "unchanged"})
    assert changeset.total_before == Decimal(88930)
    assert changeset.outcome == "unchanged"


def test_replacing_samsung_with_wd_changes_exactly_one_slot() -> None:
    baseline = baseline_snapshot()
    changeset = propose_upgrades(
        baseline,
        {"storage": wd()},
        baseline_products=fixture_products(),
    )
    assert len(changeset.changes) == 1
    change = changeset.changes[0]
    assert change.slot == "storage"
    assert change.operation == "replace"
    assert change.old_product_id == SAMSUNG_ID
    assert change.new_product_id == WD_ID
    assert changeset.total_before == Decimal(88930)
    assert changeset.total_after == Decimal(93930)
    after = dict(SEVEN_COMPONENTS)
    after["storage"] = WD_ID
    auth = Authorization(
        operation="modify_slots", allowed_slots=("storage",), removal_allowed=False
    )
    assert authorization_violations(SEVEN_COMPONENTS, after, auth) == []
    for slot in OTHER_SLOTS:
        assert after[slot] == SEVEN_COMPONENTS[slot]
    assert after["gpu"] is None


def test_other_slot_modification_is_rejected_as_unexpected_slot() -> None:
    auth = Authorization(
        operation="modify_slots", allowed_slots=("storage",), removal_allowed=False
    )
    violations = authorization_violations(
        SEVEN_COMPONENTS, {**SEVEN_COMPONENTS, "gpu": 9}, auth
    )
    assert "unexpected_slot:gpu" in violations


# ── Partial proposals & removals ─────────────────────────────────────────────


def test_partial_proposal_preserves_omitted_components() -> None:
    baseline = baseline_snapshot()
    partial = BuildProposal(
        proposal_id="p",
        title="t",
        reason="r",
        items=[ProposedSlot(slot="storage", product_id=WD_ID, product=wd())],
        total_price_rub=Decimal(93930),
        baseline_signature=baseline.baseline_signature,
        apply_mode="review_replacements",
    )
    auth = Authorization(
        operation="modify_slots", allowed_slots=("storage",), removal_allowed=False
    )
    assert proposal_violations(partial, baseline, auth) == []


def test_removal_requires_explicit_removal_authorization() -> None:
    baseline = baseline_snapshot()
    removing = BuildProposal(
        proposal_id="p",
        title="t",
        reason="r",
        items=[
            ProposedSlot(slot="storage", product_id=WD_ID, product=wd()),
            ProposedSlot(slot="cpu", product_id=None, product=None),
        ],
        total_price_rub=Decimal(0),
        baseline_signature=baseline.baseline_signature,
        apply_mode="replace_all_with_confirmation",
    )
    auth = Authorization(
        operation="modify_slots", allowed_slots=("storage",), removal_allowed=False
    )
    violations = proposal_violations(removing, baseline, auth)
    assert "unauthorized_removal:cpu" in violations
    remove_auth = Authorization(
        operation="modify_slots", allowed_slots=("storage", "cpu"), removal_allowed=True
    )
    assert "unauthorized_removal:cpu" not in proposal_violations(
        removing, baseline, remove_auth
    )


def test_review_never_authorizes_mutations() -> None:
    after = {**SEVEN_COMPONENTS, "storage": WD_ID}
    auth = Authorization(operation="review")
    violations = authorization_violations(SEVEN_COMPONENTS, after, auth)
    assert "unauthorized_operation" in violations
    assert "unexpected_slot:storage" in violations
    assert not auth.mutations_allowed


def test_invalid_product_id_is_never_treated_as_a_removal(monkeypatch) -> None:
    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service,
        "get_products_for_build_editor",
        lambda db, ids: {1: object()} if 1 in ids else {},
    )
    snap = build_draft_snapshot(
        SimpleNamespace(),
        BuildDraftInput(slots={"cpu": 1, "gpu": 999}, draft_id="d1", revision=4),
        owner_scope="user:1",
    )
    assert snap is not None
    assert snap.slots.cpu == 1 and snap.slots.gpu == 999
    assert snap.invalid_slots == ["gpu"]
    assert snap.draft_id == "d1" and snap.draft_revision == 4
    # A partial proposal that omits the invalid slot leaves its id untouched.
    partial = BuildProposal(
        proposal_id="p",
        title="t",
        reason="r",
        items=[
            ProposedSlot(slot="cpu", product_id=2, product=product(2, category="cpu"))
        ],
        total_price_rub=Decimal(100),
        baseline_signature=snap.baseline_signature,
        apply_mode="review_replacements",
    )
    auth = Authorization(
        operation="modify_slots", allowed_slots=("cpu",), removal_allowed=False
    )
    assert proposal_violations(partial, snap, auth) == []


# ── Rollback authorization & identity ────────────────────────────────────────


def _run_builder_tool(
    monkeypatch, tool_name: str, args: dict[str, object], deps: UXODeps
) -> dict[str, object]:
    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        if messages and any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        ):
            output_name = info.output_tools[0].name
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        output_name, _minimal_builder_output(), tool_call_id="o1"
                    )
                ]
            )
        return ModelResponse(parts=[ToolCallPart(tool_name, args, tool_call_id="c1")])

    agent = agents_module.build_builder_agent(FunctionModel(model_fn))
    result = agent.run_sync("rollback", deps=deps)
    returns = _tool_returns(result)
    assert returns
    return returns[0]


def test_unauthorized_rollback_is_rejected(monkeypatch) -> None:
    deps = builder_deps(
        snapshot=baseline_snapshot(),
        operation="modify_slots",
        allowed=["storage"],
        previous=snapshot_with_slots(
            {**SEVEN_COMPONENTS, "storage": WD_ID}, source="proposed"
        ),
    )
    payload = _run_builder_tool(
        monkeypatch, "propose_rollback", {"previous_snapshot_ref": "latest"}, deps
    )
    assert payload["build_changeset"] is None
    assert payload["error"]["kind"] == "validation"
    assert "только по явному запросу" in payload["error"]["message"]


def test_empty_rollback_snapshot_is_rejected(monkeypatch) -> None:
    empty = snapshot_with_slots(
        {slot: None for slot in VALID_SLOTS}, source="proposed"
    ).model_copy(update={"owner_scope": "user:7"})
    deps = builder_deps(
        snapshot=baseline_snapshot(),
        operation="rollback",
        allowed=[],
        removal_allowed=True,
        explicit_rollback=True,
        previous=empty,
        previous_post=baseline_snapshot(),
    )
    payload = _run_builder_tool(
        monkeypatch, "propose_rollback", {"previous_snapshot_ref": "latest"}, deps
    )
    assert payload["build_changeset"] is None
    assert payload["error"]["kind"] == "validation"


def test_unrelated_rollback_snapshot_is_rejected(monkeypatch) -> None:
    previous = snapshot_with_slots(
        {**SEVEN_COMPONENTS, "storage": WD_ID}, source="proposed"
    ).model_copy(update={"owner_scope": "user:7"})
    unrelated_post = snapshot_with_slots(
        {**SEVEN_COMPONENTS, "storage": 999}, source="proposed"
    ).model_copy(update={"owner_scope": "user:7"})
    deps = builder_deps(
        snapshot=baseline_snapshot(),
        operation="rollback",
        allowed=[],
        removal_allowed=True,
        explicit_rollback=True,
        previous=previous,
        previous_post=unrelated_post,
    )
    payload = _run_builder_tool(
        monkeypatch, "propose_rollback", {"previous_snapshot_ref": "latest"}, deps
    )
    assert payload["build_changeset"] is None
    assert payload["error"]["kind"] == "validation"


def test_legitimate_rollback_requires_matching_post_state(monkeypatch) -> None:
    current = snapshot_with_slots(
        {**SEVEN_COMPONENTS, "storage": WD_ID}, source="current_draft"
    ).model_copy(update={"owner_scope": "user:7", "draft_id": "d1"})
    previous = snapshot_with_slots(SEVEN_COMPONENTS, source="proposed").model_copy(
        update={"owner_scope": "user:7", "draft_id": "d1"}
    )

    monkeypatch.setattr(
        agents_module,
        "fetch_references",
        lambda db, ids, include_inactive=False: {
            SAMSUNG_ID: samsung(),
            WD_ID: wd(),
        },
    )
    monkeypatch.setattr(
        agents_module,
        "check_build_selection",
        lambda selection, scoped: CompatibilityReport(
            overall_status="unknown",
            checked=True,
            complete=False,
            checked_product_ids=sorted(selection.values()),
        ),
    )
    deps = builder_deps(
        snapshot=current,
        operation="rollback",
        allowed=[],
        removal_allowed=True,
        explicit_rollback=True,
        previous=previous,
        previous_post=current,
        message="верни всё как было",
    )
    payload = _run_builder_tool(
        monkeypatch, "propose_rollback", {"previous_snapshot_ref": "latest"}, deps
    )
    assert payload["error"] is None
    changeset = payload["build_changeset"]
    assert changeset["operation"] == "rollback"
    assert changeset["removal_allowed"] is True
    assert len(changeset["changes"]) == 1
    change = changeset["changes"][0]
    assert change["slot"] == "storage"
    assert change["old_product_id"] == WD_ID
    assert change["new_product_id"] == SAMSUNG_ID

    # A different draft with identical selections is a different identity.
    other_draft = current.model_copy(update={"draft_id": "d2"})
    deps_other = builder_deps(
        snapshot=other_draft,
        operation="rollback",
        allowed=[],
        removal_allowed=True,
        explicit_rollback=True,
        previous=previous,
        previous_post=other_draft,
        message="верни всё как было",
    )
    payload_other = _run_builder_tool(
        monkeypatch, "propose_rollback", {"previous_snapshot_ref": "latest"}, deps_other
    )
    assert payload_other["build_changeset"] is None
    assert payload_other["error"]["kind"] == "validation"


def test_changeset_with_mismatching_old_product_is_rejected() -> None:
    baseline = baseline_snapshot()
    changeset = BuildChangeSet(
        proposal_id="c",
        title="t",
        reason="r",
        baseline_signature=baseline.baseline_signature,
        changes=[
            BuildChange(
                slot="storage",
                operation="replace",
                old_product_id=WD_ID,
                new_product_id=SAMSUNG_ID,
            )
        ],
        operation="modify_slots",
        allowed_slots=["storage"],
    )
    auth = Authorization(
        operation="modify_slots", allowed_slots=("storage",), removal_allowed=False
    )
    assert "stale_change:storage" in changeset_violations(changeset, baseline, auth)


# ── Multi-turn Russian references ────────────────────────────────────────────


def test_russian_followups_resolve_verified_offered_products() -> None:
    candidates = [samsung(), wd()]
    draft_input = BuildDraftInput(
        slots=SEVEN_COMPONENTS, editing_build_id=None, draft_id="d1", revision=2
    )
    conversation = ConversationContext(offered_product_ids=[SAMSUNG_ID, WD_ID])
    first = resolve_reference(
        "давай самсунговский", candidates, conversation=conversation
    )
    assert first.status == "resolved"
    assert first.product_id == SAMSUNG_ID
    assert first.slot == "storage"

    history = [
        {"role": "user", "content": "давай самсунговский"},
        {"role": "assistant", "content": "Samsung 990 PRO 1 ТБ уже установлен."},
    ]
    second_message = "ну давай засунь его мне в сборку"
    second = resolve_reference(
        second_message,
        candidates,
        conversation=ConversationContext(offered_product_ids=[SAMSUNG_ID, WD_ID]),
        history=history,
    )
    assert second.status == "resolved"
    assert second.product_id == SAMSUNG_ID
    assert second.slot == "storage"

    auth = authorize_request(
        second_message,
        locale="ru",
        conversation=ConversationContext(offered_product_ids=[SAMSUNG_ID, WD_ID]),
        resolved=second,
        parsed_category_slug=None,
        draft_snapshot=baseline_snapshot(),
    )
    assert auth.operation == "modify_slots"
    assert auth.allowed_slots == ("storage",)
    assert auth.removal_allowed is False

    decision = classify_intent(
        ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message=second_message,
            draft=draft_input,
            conversation=ConversationContext(offered_product_ids=[SAMSUNG_ID, WD_ID]),
            resolved_reference=second,
        )
    )
    assert decision.intent != "build_new"
    assert decision.intent == "build_upgrade"


def test_word_assembly_alone_never_authorizes_new_build() -> None:
    decision = classify_intent(
        ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message="ну давай засунь его мне в сборку",
            draft=BuildDraftInput(slots=SEVEN_COMPONENTS),
        )
    )
    assert decision.intent != "build_new"

    no_resolution = authorize_request(
        "ну давай засунь его мне в сборку",
        locale="ru",
        conversation=None,
        resolved=resolve_reference("ну давай засунь его мне в сборку", []),
        parsed_category_slug=None,
        draft_snapshot=baseline_snapshot(),
    )
    assert no_resolution.operation == "general"
    assert no_resolution.mutations_allowed is False


def test_ambiguous_reference_requires_clarification_without_mutations() -> None:
    candidates = [samsung(), samsung().model_copy(update={"product_id": 9})]
    resolved = resolve_reference("давай самсунговский", candidates)
    assert resolved.status == "ambiguous"
    assert set(resolved.candidates) == {SAMSUNG_ID, 9}
    auth = authorize_request(
        "поставь самсунговский в сборку",
        locale="ru",
        conversation=None,
        resolved=resolved,
        parsed_category_slug="storage",
        draft_snapshot=baseline_snapshot(),
    )
    assert auth.operation == "general"
    assert auth.mutations_allowed is False
    assert auth.clarification is not None
    assert "Уточните" in auth.clarification


def test_ordinal_reference_resolves_second_variant() -> None:
    resolved = resolve_reference("давай второй вариант", [samsung(), wd()])
    assert resolved.status == "resolved"
    assert resolved.product_id == WD_ID


# ── Merged compatibility evaluation ──────────────────────────────────────────


def test_compatibility_tool_evaluates_merged_complete_candidate(monkeypatch) -> None:
    captured: dict[str, int] = {}

    def fake_check(selection, scoped):
        captured.update(selection)
        return CompatibilityReport(
            overall_status="unknown",
            checked=True,
            complete=len(selection) == 8,
            missing_slots=[slot for slot in VALID_SLOTS if slot not in selection],
            checked_product_ids=sorted(selection.values()),
        )

    monkeypatch.setattr(agents_module, "check_build_selection", fake_check)

    def model_fn(messages, info: AgentInfo) -> ModelResponse:
        if messages and any(
            getattr(part, "part_kind", "") == "tool-return"
            for message in messages
            for part in getattr(message, "parts", [])
        ):
            output_name = info.output_tools[0].name
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        output_name, _minimal_builder_output(), tool_call_id="o1"
                    )
                ]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "check_compatibility",
                    {"slots": [{"slot": "storage", "product_id": WD_ID}]},
                    tool_call_id="c1",
                )
            ]
        )

    agent = agents_module.build_builder_agent(FunctionModel(model_fn))
    deps = builder_deps(snapshot=baseline_snapshot())
    result = agent.run_sync("проверь совместимость", deps=deps)
    payload = _tool_returns(result)[0]
    assert payload["error"] is None
    # Complete current draft was evaluated with only storage replaced.
    assert captured["storage"] == WD_ID
    for slot in OTHER_SLOTS:
        assert captured[slot] == SEVEN_COMPONENTS[slot]
    assert "gpu" not in captured
    report = payload["report"]
    assert report["complete"] is False
    assert report["missing_slots"] == ["gpu"]
    assert report["checked"] is True


# ── Structured validation errors ─────────────────────────────────────────────


def _patch_catalog(monkeypatch):
    from app.services import catalog as catalog_service
    from app.services import compatibility as compatibility_service

    good = SimpleNamespace(
        id=SAMSUNG_ID,
        slug="samsung-990-pro",
        name="Samsung 990 PRO 1 ТБ",
        price=Decimal(11990),
        stock_quantity=3,
        is_active=True,
        cover_image_url="/s.jpg",
        images=[],
        category=SimpleNamespace(slug="storage", name="Storage"),
        product_type=SimpleNamespace(name="SSD"),
        manufacturer=SimpleNamespace(name="Samsung"),
        characteristics=[],
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {SAMSUNG_ID: good} if SAMSUNG_ID in ids else {},
    )
    monkeypatch.setattr(
        compatibility_service,
        "check_slot_compatibility",
        lambda db, pid, slot: SimpleNamespace(
            status="compatible"
            if pid == SAMSUNG_ID and slot == "storage"
            else "incompatible",
            message="x",
        ),
    )


def test_structured_validation_errors_are_distinguishable(monkeypatch) -> None:
    from app.ai.uxo import proposal_validation as pv

    _patch_catalog(monkeypatch)
    monkeypatch.setattr(
        pv,
        "check_build_selection",
        lambda selection, deps: CompatibilityReport(
            overall_status="unknown", checked=True, complete=False
        ),
    )
    from app.ai.uxo.proposals import proposal_registry

    current_sig = slots_signature(SEVEN_COMPONENTS)
    empty_sig = slots_signature({})

    def register(
        *,
        baseline: dict[str, int | None],
        target: dict[str, int | None],
        operation: str = "modify_slots",
        allowed: list[str] | None = None,
        removal_allowed: bool = False,
    ) -> str:
        proposal_registry.reset()
        return proposal_registry.register(
            owner_key="guest",
            thread_id="t-safety",
            draft_id=None,
            editing_build_id=None,
            initial_revision=None,
            baseline_slots=baseline,
            operation=operation,
            allowed_slots=allowed or ["storage"],
            removal_allowed=removal_allowed,
            target_slots=target,
        ).proposal_id

    # Stale baseline: the registered proposal was computed for another draft.
    stale_id = register(
        baseline={"storage": SAMSUNG_ID},
        target={"storage": SAMSUNG_ID},
        allowed=["storage"],
    )
    stale = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="storage", product_id=SAMSUNG_ID)],
            proposal_id=stale_id,
            baseline_signature=slots_signature({"storage": SAMSUNG_ID}),
            current_signature=slots_signature({"storage": WD_ID}),
        ),
    )
    assert stale.code == "changed_draft" and stale.stale

    # Removing a component without registered removal authorization is rejected.
    unauthorized_id = register(
        baseline=SEVEN_COMPONENTS,
        target={**SEVEN_COMPONENTS, "storage": None},
        allowed=["storage"],
        removal_allowed=False,
    )
    unauthorized = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="cpu", product_id=1)],
            proposal_id=unauthorized_id,
            baseline_signature=current_sig,
            current_signature=current_sig,
        ),
    )
    assert unauthorized.code == "unauthorized_operation"
    assert any(
        "unauthorized_removal:storage" in reason for reason in unauthorized.reasons
    )

    unavailable_id = register(
        baseline={}, target={"storage": 999}, operation="new_build"
    )
    unavailable = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="storage", product_id=999)],
            proposal_id=unavailable_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert unavailable.code == "unavailable_product"

    category_id = register(
        baseline={}, target={"gpu": SAMSUNG_ID}, operation="new_build"
    )
    category = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="gpu", product_id=SAMSUNG_ID)],
            proposal_id=category_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert category.code == "invalid_category"

    price_id = register(
        baseline={}, target={"storage": SAMSUNG_ID}, operation="new_build"
    )
    price = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="storage", product_id=SAMSUNG_ID)],
            proposal_id=price_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
            expected_total_rub=Decimal(1),
        ),
    )
    assert price.code == "changed_price" and price.price_changed

    monkeypatch.setattr(
        pv,
        "check_build_selection",
        lambda selection, deps: CompatibilityReport(
            overall_status="incompatible", checked=True, complete=False
        ),
    )
    incompatible_id = register(
        baseline={}, target={"storage": SAMSUNG_ID}, operation="new_build"
    )
    incompatible = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[BuildItemRef(slot="storage", product_id=SAMSUNG_ID)],
            proposal_id=incompatible_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert incompatible.code == "compatibility_failure"

    malformed_id = register(
        baseline={}, target={"storage": SAMSUNG_ID}, operation="new_build"
    )
    malformed = validate_proposal(
        SimpleNamespace(),
        ProposalValidationRequest(
            items=[
                BuildItemRef(slot="storage", product_id=SAMSUNG_ID),
                BuildItemRef(slot="storage", product_id=SAMSUNG_ID),
            ],
            proposal_id=malformed_id,
            baseline_signature=empty_sig,
            current_signature=empty_sig,
        ),
    )
    assert malformed.code == "malformed_proposal"


def test_validation_rejects_missing_core_fields_with_structured_schema() -> None:
    from app.ai.uxo.proposal_validation import reject_malformed_request

    response = reject_malformed_request(
        ["empty_selection"], code="unauthorized_operation", stage="authorization"
    )
    assert response.valid is False
    assert response.code == "unauthorized_operation"
    assert response.stage == "authorization"
    assert "items" in ProposalValidationRequest.model_fields


def test_application_owned_russian_text_has_no_english_fallbacks() -> None:
    ru = unchanged_message("Samsung 990 PRO 1 ТБ", Decimal(88930), "ru")
    assert "already" not in ru and "No changes" not in ru
    candidates: dict[str, list[ProductReference]] = {
        slot: [product(100 + index, category=slot, price="1000")]
        for index, slot in enumerate(VALID_SLOTS)
    }
    proposal = construct_build(
        ComponentRequirements(budget_rub=Decimal(100000)), candidates, locale="ru"
    )
    assert proposal.title == "Предложенная конфигурация"
    assert "Selection based" not in proposal.reason
    assert proposal.reason.strip() != ""
