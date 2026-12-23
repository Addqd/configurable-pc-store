"""Proposal state machine, registry scoping and idempotent transitions (no database)."""

from __future__ import annotations

import time
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.ai.bao import execution
from app.ai.bao.proposal_state import allowed_actions, classify, derive_state, view_of
from app.ai.bao.proposals import BAOProposalRegistry
from app.ai.bao.routing import comparison_period, resolve_period
from app.ai.bao.schemas import ProposalTarget
from app.services.errors import ConflictError
from tests.ai.bao.fakes import RecordingSessionFactory


def _record(registry: BAOProposalRegistry, *, before, after, owner="admin:7"):
    return registry.create(
        owner=owner,
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={"product:42": before},
        after={"product:42": after},
    )


def test_states_follow_the_actual_stored_values() -> None:
    registry = BAOProposalRegistry()
    record = _record(
        registry,
        before={"price": Decimal("12990.00"), "stock_quantity": 10},
        after={"price": Decimal("11990.00"), "stock_quantity": 15},
    )
    ready = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal("12990.00"), "stock_quantity": 10},
    )
    assert derive_state(record, {"product:42": ready}) == "ready"
    assert allowed_actions("ready", record) == ["apply", "discard"]

    untouched = view_of(record, "applied")
    assert untouched.allowed_actions == ["undo"]

    record.applied = True
    target = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal("11990.00"), "stock_quantity": 15},
    )
    assert derive_state(record, {"product:42": target}) == "applied"

    restored_stock = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal("11990.00"), "stock_quantity": 10},
    )
    assert derive_state(record, {"product:42": restored_stock}) == "restorable"
    assert allowed_actions("restorable", record) == ["apply", "discard"]

    reverted = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal("12990.00"), "stock_quantity": 10},
    )
    assert derive_state(record, {"product:42": reverted}) == "undone"

    third_party = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal("11500.00"), "stock_quantity": 15},
    )
    assert derive_state(record, {"product:42": third_party}) == "conflict"
    assert allowed_actions("conflict", record) == ["discard"]


def test_unapplied_proposal_whose_target_already_matches_is_unchanged() -> None:
    registry = BAOProposalRegistry()
    record = _record(
        registry, before={"price": Decimal(100)}, after={"price": Decimal(90)}
    )
    target = classify(
        record.before["product:42"],
        record.after["product:42"],
        {"price": Decimal(90)},
    )
    assert derive_state(record, {"product:42": target}) == "unchanged"
    assert allowed_actions("unchanged", record) == ["discard"]


def test_characteristics_are_compared_per_code() -> None:
    before = {
        "characteristics": {
            "capacity": ("options", ((1, 1),)),
            "color": ("options", ((3, 1),)),
        }
    }
    after = {
        "characteristics": {
            "capacity": ("options", ((2, 1),)),
            "color": ("options", ((3, 1),)),
        }
    }
    current = {
        "characteristics": {
            "capacity": ("options", ((2, 1),)),
            "color": ("options", ((4, 1),)),
        }
    }
    states = classify(before, after, current)
    assert states["characteristics.capacity"] == "target"
    assert states["characteristics.color"] == "third"
    assert "characteristics" not in states


def test_registry_is_owner_scoped_and_expires() -> None:
    registry = BAOProposalRegistry(ttl_seconds=1.0)
    record = _record(
        registry, before={"price": Decimal(1)}, after={"price": Decimal(2)}
    )
    assert registry.get(record.proposal_id, "admin:7") is record
    assert registry.get(record.proposal_id, "admin:8") is None
    record.expires_at = time.monotonic() - 1
    assert registry.get(record.proposal_id, "admin:7") is None
    assert registry.expired_reclaimed == 1


def test_identical_transition_retry_never_applies_twice(monkeypatch) -> None:
    registry = BAOProposalRegistry()
    monkeypatch.setattr(execution, "bao_proposal_registry", registry)
    record = registry.create(
        owner="admin:7",
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={"product:42": {"price": Decimal("10000.00")}},
        after={"product:42": {"price": Decimal("9500.00")}},
    )
    writes: list[Decimal] = []
    session_factory = RecordingSessionFactory()

    class FakeUser:
        id = 7
        role = "admin"
        status = "active"

    monkeypatch.setattr(execution, "_load_actor", lambda db, admin: FakeUser())
    monkeypatch.setattr(
        execution,
        "_current_product",
        lambda db, product_id: ({"price": Decimal("10000.00")}, datetime.now(UTC)),
    )

    def fake_update(db, actor, product_id, model, expected_updated_at=None):
        writes.append(model.price)  # type: ignore[arg-type]
        return object()

    monkeypatch.setattr(execution.product_admin_service, "update_product", fake_update)

    first = execution.apply_transition(
        session_factory, examination_admin(), record.proposal_id, "tr-00000001", 1
    )
    assert first.proposal.state == "applied"
    assert writes == [Decimal("9500.00")]
    second = execution.apply_transition(
        session_factory, examination_admin(), record.proposal_id, "tr-00000001", 1
    )
    assert second.duplicate is True
    assert writes == [Decimal("9500.00")]
    revision_after = record.revision
    with pytest.raises(execution.ProposalRevisionError):
        execution.apply_transition(
            session_factory, examination_admin(), record.proposal_id, "tr-00000002", 1
        )
    assert record.revision == revision_after


def examination_admin():
    from tests.ai.bao.fakes import admin

    return admin()


def test_undo_only_returns_the_fields_this_transition_changed(monkeypatch) -> None:
    registry = BAOProposalRegistry()
    monkeypatch.setattr(execution, "bao_proposal_registry", registry)
    record = registry.create(
        owner="admin:7",
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={"product:42": {"price": Decimal("10000.00"), "stock_quantity": 10}},
        after={"product:42": {"price": Decimal("9500.00"), "stock_quantity": 10}},
    )
    session_factory = RecordingSessionFactory()
    current = {"price": Decimal("10000.00"), "stock_quantity": 10}

    class FakeUser:
        id = 7
        role = "admin"
        status = "active"

    monkeypatch.setattr(execution, "_load_actor", lambda db, admin: FakeUser())
    monkeypatch.setattr(
        execution,
        "_current_product",
        lambda db, product_id: (dict(current), datetime.now(UTC)),
    )

    def fake_update(db, actor, product_id, model, expected_updated_at=None):
        fields = model.model_fields_set
        if "price" in fields:
            current["price"] = model.price
        if "stock_quantity" in fields:
            current["stock_quantity"] = model.stock_quantity
        return object()

    monkeypatch.setattr(execution.product_admin_service, "update_product", fake_update)
    execution.apply_transition(
        session_factory, examination_admin(), record.proposal_id, "tr-apply-01", 1
    )
    assert current["price"] == Decimal("9500.00")
    # A third party already returned the stock to 10 -> only the price is undone.
    undo = execution.undo_transition(
        session_factory,
        examination_admin(),
        record.proposal_id,
        "tr-undo-01",
        record.revision,
    )
    assert undo.proposal.state == "undone"
    assert current["price"] == Decimal("10000.00")
    assert current["stock_quantity"] == 10


def test_third_party_value_blocks_the_write(monkeypatch) -> None:
    registry = BAOProposalRegistry()
    monkeypatch.setattr(execution, "bao_proposal_registry", registry)
    record = registry.create(
        owner="admin:7",
        operation="product.update",
        target=ProposalTarget(kind="product", title="SSD", product_id=42),
        changes=[],
        payload={"product_id": 42},
        before={"product:42": {"price": Decimal("10000.00")}},
        after={"product:42": {"price": Decimal("9500.00")}},
    )

    class FakeUser:
        id = 7
        role = "admin"
        status = "active"

    monkeypatch.setattr(execution, "_load_actor", lambda db, admin: FakeUser())
    monkeypatch.setattr(
        execution,
        "_current_product",
        lambda db, product_id: ({"price": Decimal("11000.00")}, datetime.now(UTC)),
    )

    def fail_update(*args, **kwargs):  # pragma: no cover - must not be called
        raise ConflictError("must not write")

    monkeypatch.setattr(execution.product_admin_service, "update_product", fail_update)
    result = execution.apply_transition(
        RecordingSessionFactory(),
        examination_admin(),
        record.proposal_id,
        "tr-conflict",
        1,
    )
    assert result.proposal.state == "conflict"


def test_relative_dates_are_fixed_once_on_the_server() -> None:
    today = date(2026, 12, 22)
    last_30 = resolve_period("Покажи продажи за последние 30 дней", today=today)
    assert last_30 is not None
    assert last_30.date_from == date(2026, 11, 23)
    assert last_30.date_to == today
    november = resolve_period("График продаж этого SSD за ноябрь", today=today)
    assert november is not None
    assert (november.date_from, november.date_to) == (
        date(2026, 11, 1),
        date(2026, 11, 30),
    )
    previous = comparison_period(november)
    assert (previous.date_from, previous.date_to) == (
        date(2026, 10, 1),
        date(2026, 10, 31),
    )
    iso = resolve_period("2026-11-01 2026-11-30", today=today)
    assert iso == november
    assert resolve_period("непонятно", today=today) is None
