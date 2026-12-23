"""Idempotent, identity-bound proposal acknowledgement regression tests.

Covers the server-side application registry and the HTTP confirmation contract:
an identical replay of an already accepted acknowledgement is a success that
never increments the application counter, never creates another applied
revision and preserves the applied status; a genuine restoration requires a
distinct validated mutation after an actual draft change; every identity
mismatch (owner, token, draft, signature, revision, expiry) is rejected.
"""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.ai.uxo.dependencies import get_ai_session_factory
from app.ai.uxo.guards import chat_rate_limiter
from app.ai.uxo.proposals import ProposalRegistry, proposal_registry
from app.ai.uxo.schemas import slots_signature
from app.api import ai as ai_api
from app.main import app
from app.schemas.build import VALID_SLOTS
from tests.ai.fakes import RecordingSessionFactory

SLOTS = tuple(VALID_SLOTS)
SIGNATURE = slots_signature({"cpu": 1})
SIGNATURE_B = slots_signature({"cpu": 2})


def _register(
    registry: ProposalRegistry,
    *,
    owner: str = "guest:owner",
    draft_id: str | None = "draft-1",
    revision: int | None = 3,
):
    return registry.register(
        owner_key=owner,
        thread_id="thread",
        draft_id=draft_id,
        editing_build_id=None,
        initial_revision=revision,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )


def _validated(
    registry: ProposalRegistry,
    record,
    *,
    owner: str = "guest:owner",
    total: str = "15000",
    signature: str = SIGNATURE,
    draft_id: str | None = "draft-1",
    pre_revision: int | None = 3,
) -> str:
    token = registry.mark_validated(
        record.proposal_id,
        owner,
        total_price_rub=Decimal(total),
        signature=signature,
        draft_id=draft_id,
        draft_revision=pre_revision,
    )
    assert token
    return token


def test_identical_acknowledgement_is_counted_once() -> None:
    registry = ProposalRegistry()
    record = _register(registry)
    token = _validated(registry, record)
    identity = {
        "token": token,
        "draft_id": "draft-1",
        "draft_revision": 4,
        "signature": SIGNATURE,
    }
    first = registry.complete_application(record.proposal_id, "guest:owner", **identity)
    assert first.applied is True
    assert first.duplicate is False
    assert first.status == "applied"
    assert record.application_count == 1
    assert record.applied_revisions == [4]

    # Lost HTTP response → the exact same acknowledgement is retried twice.
    for _ in range(2):
        retry = registry.complete_application(
            record.proposal_id, "guest:owner", **identity
        )
        assert retry.applied is True
        assert retry.duplicate is True
        assert retry.status == "applied"
    assert record.application_count == 1
    assert record.status == "applied"
    assert record.applied_revisions == [4]


def test_concurrent_identical_acknowledgements_are_serialized() -> None:
    registry = ProposalRegistry()
    record = _register(registry)
    token = _validated(registry, record)
    identity = {
        "token": token,
        "draft_id": "draft-1",
        "draft_revision": 4,
        "signature": SIGNATURE,
    }

    def _call(_: int):
        return registry.complete_application(
            record.proposal_id, "guest:owner", **identity
        )

    with ThreadPoolExecutor(max_workers=8) as pool:
        outcomes = list(pool.map(_call, range(8)))
    assert all(outcome.applied for outcome in outcomes)
    assert sum(1 for outcome in outcomes if not outcome.duplicate) == 1
    assert record.application_count == 1
    assert record.applied_revisions == [4]
    assert record.status == "applied"


def test_genuine_restoration_requires_a_distinct_validated_mutation() -> None:
    registry = ProposalRegistry()
    record = _register(registry)
    token = _validated(registry, record)
    first = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=token,
        draft_id="draft-1",
        draft_revision=4,
        signature=SIGNATURE,
    )
    assert first.applied and record.application_count == 1

    # Re-using the same validated token with different data is never an apply.
    reused = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=token,
        draft_id="draft-1",
        draft_revision=5,
        signature=SIGNATURE,
    )
    assert reused.applied is False
    assert reused.code == "revision_mismatch"
    assert record.application_count == 1

    # A distinct validated mutation after an actual draft change is accepted.
    new_token = _validated(registry, record, signature=SIGNATURE_B, pre_revision=6)
    assert new_token != token
    restored = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=new_token,
        draft_id="draft-1",
        draft_revision=7,
        signature=SIGNATURE_B,
    )
    assert restored.applied is True
    assert restored.duplicate is False
    assert restored.status == "restored"
    assert record.status == "restored"
    assert record.application_count == 2
    assert record.applied_revisions == [4, 7]

    # Replaying the restoration is again idempotent.
    replay = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=new_token,
        draft_id="draft-1",
        draft_revision=7,
        signature=SIGNATURE_B,
    )
    assert replay.applied is True and replay.duplicate is True
    assert record.application_count == 2
    assert record.status == "restored"


@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        ({"owner": "user:99"}, "proposal_expired"),
        ({"token": "cnf_wrong"}, "stale_validation"),
        ({"draft_id": "other-draft"}, "draft_mismatch"),
        ({"draft_id": None}, "draft_mismatch"),
        ({"signature": None}, "signature_mismatch"),
        ({"signature": SIGNATURE_B}, "signature_mismatch"),
        ({"draft_revision": 3}, "revision_mismatch"),
        ({"draft_revision": 5}, "revision_mismatch"),
        ({"draft_revision": None}, "revision_mismatch"),
    ],
    ids=[
        "foreign-owner",
        "wrong-token",
        "wrong-draft",
        "missing-draft",
        "missing-signature",
        "wrong-signature",
        "pre-application-revision",
        "future-revision",
        "missing-revision",
    ],
)
def test_every_identity_mismatch_is_rejected(overrides: dict, code: str) -> None:
    registry = ProposalRegistry()
    record = _register(registry)
    token = _validated(registry, record)
    payload = {
        "owner": "guest:owner",
        "token": token,
        "draft_id": "draft-1",
        "draft_revision": 4,
        "signature": SIGNATURE,
    }
    payload.update(overrides)
    owner = payload.pop("owner")
    outcome = registry.complete_application(record.proposal_id, owner, **payload)
    assert outcome.applied is False
    assert outcome.code == code
    assert record.application_count == 0
    assert record.applied_revisions == []
    assert record.status == "validated"


def test_expired_proposal_is_rejected(monkeypatch) -> None:
    registry = ProposalRegistry(ttl_seconds=1.0)
    record = _register(registry)
    token = _validated(registry, record)
    # Simulate the TTL passing without sleeping a full second in the suite.
    record.expires_at = time.monotonic() - 1.0
    outcome = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=token,
        draft_id="draft-1",
        draft_revision=4,
        signature=SIGNATURE,
    )
    assert outcome.applied is False
    assert outcome.code == "proposal_expired"
    assert record.application_count == 0


def test_price_move_invalidates_confirmation_and_never_counts() -> None:
    registry = ProposalRegistry()
    record = _register(registry)
    token = _validated(registry, record)
    moved = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=token,
        draft_id="draft-1",
        draft_revision=4,
        signature=SIGNATURE,
        current_total_rub=Decimal(17000),
        total_signature=SIGNATURE,
    )
    assert moved.applied is False
    assert moved.code == "changed_price"
    assert moved.total_price_rub == Decimal(17000)
    assert moved.token and moved.token != token
    assert record.application_count == 0
    # The old confirmation is no longer valid, the fresh one is accepted.
    stale = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=token,
        draft_id="draft-1",
        draft_revision=4,
        signature=SIGNATURE,
    )
    assert stale.applied is False and stale.code == "stale_validation"
    accepted = registry.complete_application(
        record.proposal_id,
        "guest:owner",
        token=moved.token,
        draft_id="draft-1",
        draft_revision=4,
        signature=SIGNATURE,
        current_total_rub=Decimal(17000),
        total_signature=SIGNATURE,
    )
    assert accepted.applied is True
    assert record.application_count == 1


# ── HTTP wire contract ───────────────────────────────────────────────────────


def _detail(price: Decimal) -> SimpleNamespace:
    return SimpleNamespace(
        id=1,
        slug="cpu-1",
        name="CPU 1",
        price=price,
        stock_quantity=4,
        is_active=True,
        cover_image_url="/media/1.jpg",
        images=[],
        category=SimpleNamespace(slug="cpu", name="CPU"),
        product_type=SimpleNamespace(name="CPU"),
        manufacturer=SimpleNamespace(name="Brand"),
        characteristics=[],
    )


def test_endpoint_acknowledges_identical_retries_once(monkeypatch) -> None:
    proposal_registry.reset()
    guest_cookie = {"pc_ai_guest": ai_api._sign_guest("idemguest")}
    record = proposal_registry.register(
        owner_key="guest:idemguest",
        thread_id="thread",
        draft_id="draft-1",
        editing_build_id=None,
        initial_revision=3,
        baseline_slots={},
        operation="new_build",
        allowed_slots=list(SLOTS),
        removal_allowed=False,
        target_slots={"cpu": 1},
    )
    token = proposal_registry.mark_validated(
        record.proposal_id,
        "guest:idemguest",
        total_price_rub=Decimal(15000),
        signature=SIGNATURE,
        draft_id="draft-1",
        draft_revision=3,
    )
    assert token
    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: _detail(Decimal(15000)) for pid in ids},
    )
    app.dependency_overrides[get_ai_session_factory] = lambda: RecordingSessionFactory()
    chat_rate_limiter.clear()
    try:
        client = TestClient(app)
        payload = {
            "proposal_id": record.proposal_id,
            "confirmation_token": token,
            "draft_id": "draft-1",
            "draft_revision": 4,
            "signature": SIGNATURE,
        }
        first = client.post(
            "/api/v1/ai/proposals/applied", json=payload, cookies=guest_cookie
        )
        assert first.status_code == 200
        first_body = first.json()
        assert first_body["applied"] is True
        assert first_body["code"] is None
        assert first_body["total_price_rub"] is None
        assert first_body["confirmation_token"] is None
        assert record.status == "applied"
        assert record.application_count == 1
        assert record.applied_revisions == [4]

        # Identical retry after a lost response: success, nothing double counted.
        for _ in range(2):
            retry = client.post(
                "/api/v1/ai/proposals/applied", json=payload, cookies=guest_cookie
            )
            assert retry.status_code == 200
            assert retry.json()["applied"] is True
        assert record.status == "applied"
        assert record.application_count == 1
        assert record.applied_revisions == [4]

        # A mismatched identity is rejected over HTTP with the snake_case contract.
        wrong = client.post(
            "/api/v1/ai/proposals/applied",
            json={**payload, "signature": SIGNATURE_B},
            cookies=guest_cookie,
        )
        assert wrong.status_code == 200
        assert wrong.json()["applied"] is False
        assert wrong.json()["code"] == "signature_mismatch"
        assert record.application_count == 1
    finally:
        app.dependency_overrides.pop(get_ai_session_factory, None)
        chat_rate_limiter.clear()
        proposal_registry.reset()
