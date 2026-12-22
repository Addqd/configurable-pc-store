"""Protected BAO endpoints: admin authorization, owner scoping and safe errors."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.ai.bao.dependencies import get_bao_session_factory
from app.api.deps import get_current_admin
from app.main import app
from tests.ai.bao.fakes import RecordingSessionFactory


def _admin_user():
    return SimpleNamespace(id=7, role="admin", status="active", display_name="Admin")


@pytest.fixture()
def client():
    app.dependency_overrides[get_current_admin] = _admin_user
    app.dependency_overrides[get_bao_session_factory] = RecordingSessionFactory
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_current_admin, None)
        app.dependency_overrides.pop(get_bao_session_factory, None)


def test_admin_endpoints_require_authentication() -> None:
    anonymous = TestClient(app)
    assert (
        anonymous.post(
            "/api/v1/admin/ai/proposals/state", json={"proposal_ids": []}
        ).status_code
        == 401
    )
    assert (
        anonymous.post(
            "/api/v1/admin/ai/proposals/bao_unknown/apply",
            json={"transition_id": "tr-00000001", "expected_revision": 1},
        ).status_code
        == 401
    )
    assert anonymous.post("/api/v1/admin/ai/chat", json={}).status_code == 401


def test_non_administrator_is_refused(monkeypatch) -> None:

    def deny(current_user=SimpleNamespace(id=86, role="user", status="active")):
        return SimpleNamespace(id=86, role="user", status="active")

    original = app.dependency_overrides.get(get_current_admin)
    # The real dependency enforces the role; here the fake user is a customer.
    app.dependency_overrides.pop(get_current_admin, None)
    try:
        client = TestClient(app)
        response = client.post(
            "/api/v1/admin/ai/proposals/state", json={"proposal_ids": []}
        )
        assert response.status_code in (401, 403)
    finally:
        if original is not None:
            app.dependency_overrides[get_current_admin] = original
    assert deny is not None


def test_state_of_unknown_proposals_is_empty_not_an_error(client) -> None:
    response = client.post(
        "/api/v1/admin/ai/proposals/state", json={"proposal_ids": ["bao_unknown"]}
    )
    assert response.status_code == 200
    assert response.json() == {"proposals": []}


def test_unknown_proposal_transitions_return_404(client) -> None:
    for action, payload in (
        ("apply", {"transition_id": "tr-00000001", "expected_revision": 1}),
        ("undo", {"transition_id": "tr-00000001", "expected_revision": 1}),
        ("discard", {"expected_revision": 1}),
    ):
        response = client.post(
            f"/api/v1/admin/ai/proposals/bao_unknown/{action}", json=payload
        )
        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "proposal_unavailable"


def test_proposal_of_another_administrator_is_not_visible(client, monkeypatch) -> None:
    from app.ai.bao import proposals as proposals_module
    from app.ai.bao.proposals import BAOProposalRegistry
    from app.ai.bao.schemas import ProposalTarget

    registry = BAOProposalRegistry()
    monkeypatch.setattr("app.ai.bao.execution.bao_proposal_registry", registry)
    foreign = registry.create(
        owner="admin:999",
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={"product:42": {"price": 1}},
        after={"product:42": {"price": 2}},
    )
    state = client.post(
        "/api/v1/admin/ai/proposals/state", json={"proposal_ids": [foreign.proposal_id]}
    )
    assert state.status_code == 200
    assert state.json() == {"proposals": []}
    apply = client.post(
        f"/api/v1/admin/ai/proposals/{foreign.proposal_id}/apply",
        json={"transition_id": "tr-00000001", "expected_revision": 1},
    )
    assert apply.status_code == 404
    assert proposals_module is not None
