"""Focused tests for the six Builder skills."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.ai.uxo.schemas import (
    BuildSlots,
    BuildSnapshot,
    CompatibilityReport,
    ComponentRequirements,
)
from app.ai.uxo.skills.builder.build_diff.handler import diff_builds
from app.ai.uxo.skills.builder.build_review.handler import review_build
from app.ai.uxo.skills.builder.build_rollback.handler import reverse_change_set
from app.ai.uxo.skills.builder.build_upgrade.handler import propose_upgrades
from app.ai.uxo.skills.builder.compatibility_analysis.handler import (
    check_build_selection,
    map_compatibility_result,
)
from app.ai.uxo.skills.builder.pc_configuration.handler import construct_build
from app.services import compatibility as compatibility_service
from tests.ai.fakes import deps, product, snapshot, user


def test_construct_build_uses_eight_unique_slots() -> None:
    candidates = {
        "cpu": [product(1, category="cpu", price="20000")],
        "gpu": [product(2, category="gpu", price="50000")],
        "ram": [product(3, category="ram", price="8000")],
    }
    proposal = construct_build(ComponentRequirements(), candidates)
    slots = [item.slot for item in proposal.items]
    assert len(slots) == 8 and len(set(slots)) == 8
    assert proposal.total_price_rub == Decimal(78000)
    assert set(proposal.missing_slots) == {"mobo", "storage", "psu", "case", "cooling"}
    assert proposal.apply_mode == "fill_empty"
    assert proposal.compatibility is None
    assert proposal.baseline_signature


def test_construct_build_preserves_baseline_selection() -> None:
    baseline = snapshot({"cpu": 99})
    candidates = {
        "cpu": [product(1, category="cpu", price="1000")],
        "gpu": [product(2, category="gpu", price="50000")],
    }
    proposal = construct_build(ComponentRequirements(), candidates, baseline=baseline)
    cpu = next(item for item in proposal.items if item.slot == "cpu")
    assert cpu.product_id == 99  # existing selection was not replaced or dropped
    assert cpu.product is None  # metadata only if not hydrated by the caller
    assert proposal.baseline_signature == baseline.baseline_signature


def test_construct_build_hydrates_existing_products_and_total() -> None:
    baseline = snapshot({"cpu": 99})
    existing = product(99, category="cpu", price="12000")
    candidates = {
        "cpu": [product(1, category="cpu", price="1000")],
        "gpu": [product(2, category="gpu", price="50000")],
    }
    proposal = construct_build(
        ComponentRequirements(budget_rub=Decimal(100000)),
        candidates,
        baseline=baseline,
        baseline_products={99: existing},
    )
    cpu = next(item for item in proposal.items if item.slot == "cpu")
    gpu = next(item for item in proposal.items if item.slot == "gpu")
    assert cpu.product_id == 99 and cpu.product == existing
    assert gpu.product_id == 2 and gpu.product is not None
    assert proposal.total_price_rub == Decimal(62000)
    assert "cpu" not in proposal.missing_slots


def test_construct_build_total_budget_is_not_per_slot() -> None:
    slots = [
        "cpu",
        "mobo",
        "gpu",
        "ram",
        "storage",
        "psu",
        "case",
        "cooling",
    ]
    candidates = {
        slot: [product(i + 10, category=slot, price="30000")]
        for i, slot in enumerate(slots)
    }
    proposal = construct_build(
        ComponentRequirements(budget_rub=Decimal(100000)), candidates
    )
    assert proposal.total_price_rub <= Decimal(100000)
    selected = [item for item in proposal.items if item.product_id is not None]
    assert 1 <= len(selected) < 8
    assert len(proposal.missing_slots) == 8 - len(selected)
    assert "Бюджет не покрывает" in proposal.reason


def test_construct_build_budget_includes_existing_selection() -> None:
    baseline = snapshot({"cpu": 99})
    existing = product(99, category="cpu", price="95000")
    candidates = {
        "gpu": [product(2, category="gpu", price="10000")],
    }
    proposal = construct_build(
        ComponentRequirements(budget_rub=Decimal(100000)),
        candidates,
        baseline=baseline,
        baseline_products={99: existing},
    )
    assert proposal.total_price_rub == Decimal(95000)
    assert (
        next(item for item in proposal.items if item.slot == "gpu").product_id is None
    )
    assert "gpu" in proposal.missing_slots


def test_construct_build_unknown_baseline_price_does_not_add_above_budget() -> None:
    baseline = snapshot({"cpu": 99})
    proposal = construct_build(
        ComponentRequirements(budget_rub=Decimal(50000)),
        {"gpu": [product(2, category="gpu", price="10000")]},
        baseline=baseline,
    )
    assert next(item for item in proposal.items if item.slot == "cpu").product_id == 99
    assert (
        next(item for item in proposal.items if item.slot == "gpu").product_id is None
    )
    assert "Стоимость уже выбранных деталей неизвестна" in proposal.reason


def test_construct_build_respects_budget_and_stock() -> None:
    candidates = {
        "gpu": [
            product(1, category="gpu", price="50000", stock=0),
            product(2, category="gpu", price="30000", stock=5),
            product(3, category="gpu", price="70000", stock=5),
        ]
    }
    proposal = construct_build(
        ComponentRequirements(slot="gpu", budget_rub=Decimal(40000)), candidates
    )
    gpu = next(item for item in proposal.items if item.slot == "gpu")
    assert gpu.product is not None and gpu.product.product_id == 2


def test_construct_build_apply_mode_replace_all() -> None:
    baseline = snapshot({"cpu": 1, "gpu": 2})
    # Explicit selection through build_proposal_from_selection replaces both.
    from app.ai.uxo.skills.builder.pc_configuration.handler import (
        build_proposal_from_selection,
    )

    proposal = build_proposal_from_selection(
        {"cpu": 10, "gpu": 20},
        {10: product(10, category="cpu"), 20: product(20, category="gpu")},
        baseline=baseline,
        proposal_id="p",
    )
    assert proposal.apply_mode == "replace_all_with_confirmation"


def test_compatibility_analysis_uses_backend_result(monkeypatch) -> None:
    result = SimpleNamespace(
        status="unknown",
        items=[
            SimpleNamespace(
                slot="cpu",
                product_id=1,
                product_name="CPU",
                status="compatible",
                message="ok",
                details=[
                    SimpleNamespace(
                        slot="cpu",
                        product_id=1,
                        product_name="CPU",
                        code="socket",
                        name="Сокет",
                        unit=None,
                        display_value="AM5",
                    )
                ],
            ),
            SimpleNamespace(
                slot="cpu+mobo_socket",
                product_id=0,
                product_name="",
                status="unknown",
                message="missing",
                details=[],
            ),
        ],
    )
    called: dict[str, object] = {}

    def fake_check(db, selections):
        called["selections"] = selections
        return result

    monkeypatch.setattr(compatibility_service, "check_selections", fake_check)
    report = check_build_selection({"cpu": 1, "gpu": 2}, SimpleNamespace(db=object()))
    assert called["selections"] == {"cpu": 1, "gpu": 2}
    assert report.overall_status == "unknown"
    assert report.source == "backend"
    assert report.checked_product_ids == [1, 2]
    assert report.items[0].check == "slot_cpu"
    assert report.items[1].check == "cpu+mobo_socket"
    assert report.items[1].slot is None


def test_compatibility_analysis_rejects_unknown_slot_and_bad_id(monkeypatch) -> None:
    with pytest.raises(ValueError):
        check_build_selection({"bench": 1}, SimpleNamespace(db=object()))
    with pytest.raises(ValueError):
        check_build_selection({"cpu": 0}, SimpleNamespace(db=object()))


def test_map_compatibility_result_never_upgrades_status() -> None:
    result = SimpleNamespace(status="incompatible", items=[])
    assert map_compatibility_result(result).overall_status == "incompatible"


def test_build_diff_add_replace_remove() -> None:
    before = snapshot({"cpu": 1, "gpu": 2, "ram": 3})
    after = snapshot({"cpu": 1, "gpu": 4, "ram": None, "psu": 5})
    change_set = diff_builds(before, after)
    operations = {change.slot: change.operation for change in change_set.changes}
    assert operations == {"gpu": "replace", "ram": "remove", "psu": "add"}
    assert [c.slot for c in change_set.changes] == ["gpu", "ram", "psu"]
    assert change_set.total_before is None
    assert diff_builds(before, before).changes == []


def test_build_diff_totals_only_with_known_prices() -> None:
    before = snapshot({"cpu": 1})
    after = snapshot({"cpu": 2})
    refs = {
        1: product(1, category="cpu", price="100"),
        2: product(2, category="cpu", price="250"),
    }
    change_set = diff_builds(before, after, before_products=refs, after_products=refs)
    assert change_set.total_before == Decimal(100)
    assert change_set.total_after == Decimal(250)
    partial = diff_builds(before, after, after_products=refs)
    assert partial.total_before is None and partial.total_after == Decimal(250)


def test_build_upgrade_explicit_changes() -> None:
    baseline = snapshot({"cpu": 1, "gpu": 2})
    change_set = propose_upgrades(
        baseline,
        {
            "gpu": product(9, category="gpu", price="60000"),
            "ram": product(8, category="ram", price="9000"),
        },
    )
    ops = {c.slot: c.operation for c in change_set.changes}
    assert ops == {"gpu": "replace", "ram": "add"}
    assert "cpu" not in ops
    with pytest.raises(ValueError):
        propose_upgrades(baseline, {"bench": product(1)})


def test_build_rollback_exact_inverse() -> None:
    previous = snapshot({"cpu": 1, "gpu": 2})
    current = snapshot({"cpu": 1, "gpu": 5, "ram": 3})
    change_set = reverse_change_set(previous, current, reversal_of="p-1")
    ops = {c.slot: c.operation for c in change_set.changes}
    assert ops == {"gpu": "replace", "ram": "remove"}
    assert change_set.reversal_of == "p-1"
    assert change_set.apply_mode == "review_replacements"
    assert reverse_change_set(previous, previous).changes == []


def test_build_review_snapshot_lists_issues(monkeypatch) -> None:
    monkeypatch.setattr(
        compatibility_service,
        "check_selections",
        lambda db, sel: SimpleNamespace(
            status="unknown",
            items=[
                SimpleNamespace(
                    slot="cpu",
                    product_id=3,
                    product_name="CPU",
                    status="unknown",
                    message="missing spec",
                    details=[],
                )
            ],
        ),
    )
    from app.services import build_service  # noqa: F401 - imported for namespace
    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service, "get_active_products_by_ids", lambda db, ids: {}
    )
    review = review_build(snapshot({"cpu": 3}), SimpleNamespace(db=object(), user=None))
    assert "cpu" not in review.missing_slots  # cpu is filled
    assert "gpu" in review.missing_slots
    assert any("unknown" in issue for issue in review.issues)
    assert any("unavailable" in issue for issue in review.issues)
    assert review.suggestions


def test_build_review_saved_build_requires_owner(monkeypatch) -> None:
    with pytest.raises(PermissionError):
        review_build(42, SimpleNamespace(db=object(), user=None))
    from app.services import build_service

    monkeypatch.setattr(build_service, "get_build", lambda db, bid, uid: None)
    with pytest.raises(LookupError):
        review_build(42, deps(user=user(7)))
    monkeypatch.setattr(
        compatibility_service,
        "check_selections",
        lambda db, sel: SimpleNamespace(status="unknown", items=[]),
    )
    from app.services import catalog as catalog_service

    monkeypatch.setattr(
        catalog_service, "get_active_products_by_ids", lambda db, ids: {}
    )
    assert (
        review_build(snapshot({"cpu": 1}), deps(user=user(7))).snapshot.source
        == "current_draft"
    )


def test_build_upgrade_hydrates_old_and_new_products_and_totals() -> None:
    baseline = snapshot({"cpu": 1, "gpu": 2})
    old_cpu = product(1, category="cpu", price="20000")
    old_gpu = product(2, category="gpu", price="30000")
    new_gpu = product(9, category="gpu", price="50000")
    change_set = propose_upgrades(
        baseline,
        {"gpu": new_gpu},
        baseline_products={1: old_cpu, 2: old_gpu},
    )
    change = change_set.changes[0]
    assert change.slot == "gpu" and change.operation == "replace"
    assert change.old_product == old_gpu
    assert change.new_product == new_gpu
    assert change_set.total_before == Decimal(50000)
    assert change_set.total_after == Decimal(70000)


def test_build_rollback_hydrates_old_and_new_products() -> None:
    current = snapshot({"cpu": 1, "gpu": 9})
    previous = snapshot({"cpu": 1, "gpu": 2})
    cpu = product(1, category="cpu", price="20000")
    old_gpu = product(2, category="gpu", price="30000")
    current_gpu = product(9, category="gpu", price="50000")
    change_set = reverse_change_set(
        previous,
        current,
        current_products={1: cpu, 9: current_gpu},
        previous_products={1: cpu, 2: old_gpu},
    )
    change = change_set.changes[0]
    assert change.old_product == current_gpu
    assert change.new_product == old_gpu


def test_construct_build_unknown_category_candidate_stays_missing() -> None:
    proposal = construct_build(
        ComponentRequirements(slot="cpu"),
        {"cpu": [product(1, category="gpu")]},
    )
    assert proposal.missing_slots.count("cpu") == 1
    assert isinstance(proposal.total_price_rub, Decimal)
    assert BuildSlots(
        **{
            s: None
            for s in ("cpu", "mobo", "gpu", "ram", "storage", "psu", "case", "cooling")
        }
    )
    assert CompatibilityReport(overall_status="unknown").source == "backend"
    assert BuildSnapshot  # imported model stays available to callers
