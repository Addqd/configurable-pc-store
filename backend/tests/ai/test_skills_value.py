"""Focused tests for the five Value skills."""

from __future__ import annotations

from decimal import Decimal

from app.ai.uxo.schemas import (
    BuildChange,
    BuildChangeSet,
    ValueEvidence,
    ValueEvidenceItem,
)
from app.ai.uxo.skills.value.budget_optimization.handler import optimize_within_budget
from app.ai.uxo.skills.value.price_comparison.handler import compare_verified_prices
from app.ai.uxo.skills.value.price_performance.handler import assess_value
from app.ai.uxo.skills.value.tradeoff_explanation.handler import summarize_tradeoffs
from app.ai.uxo.skills.value.upgrade_evaluation.handler import (
    evaluate_upgrade,
    money_delta,
)
from tests.ai.fakes import product, snapshot


def test_price_comparison_exact_decimal() -> None:
    comparison = compare_verified_prices(
        [product(1, price="10000"), product(2, price="25000"), product(2, price="1")]
    )
    assert [e.product_id for e in comparison.entries] == [1, 2]
    assert comparison.cheapest_product_id == 1
    assert comparison.most_expensive_product_id == 2
    assert comparison.spread_rub == Decimal("15000.00")
    assert comparison.spread_percent == Decimal("150.00")


def test_price_comparison_empty_and_unavailable_note() -> None:
    empty = compare_verified_prices([])
    assert empty.entries == [] and empty.notes
    comparison = compare_verified_prices([product(1, stock=0), product(2, stock=5)])
    assert comparison.notes


def test_price_comparison_zero_price_guard() -> None:
    comparison = compare_verified_prices(
        [product(1, price="0"), product(2, price="10")]
    )
    assert comparison.spread_percent is None


def test_budget_optimization_minimal_and_recommended() -> None:
    candidates = {
        "cpu": [
            product(1, category="cpu", price="10000"),
            product(2, category="cpu", price="15000"),
        ],
        "gpu": [
            product(3, category="gpu", price="30000"),
            product(4, category="gpu", price="35000"),
        ],
    }
    options = optimize_within_budget(candidates, Decimal(55000))
    assert options.minimal_feasible is not None
    assert options.minimal_feasible.total_price_rub == Decimal(40000)
    assert options.minimal_feasible.within_budget
    assert options.recommended is not None
    assert options.recommended.total_price_rub <= Decimal(55000)
    assert len(options.options) <= 4


def test_budget_optimization_over_budget_and_empty() -> None:
    candidates = {"gpu": [product(1, category="gpu", price="90000")]}
    options = optimize_within_budget(candidates, Decimal(10000))
    assert options.minimal_feasible is not None
    assert options.minimal_feasible.within_budget is False
    assert options.minimal_feasible.remaining_rub == Decimal("-80000.00")
    none = optimize_within_budget({"gpu": [product(1, stock=0)]}, Decimal(10000))
    assert none.minimal_feasible is None and none.recommended is None


def test_budget_optimization_filters_inactive_products() -> None:
    options = optimize_within_budget(
        {"gpu": [product(1, active=False, price="1"), product(2, price="5000")]},
        Decimal(10000),
    )
    assert options.minimal_feasible is not None
    assert options.minimal_feasible.selected[0].product is not None
    assert options.minimal_feasible.selected[0].product.product_id == 2  # type: ignore[union-attr]


def test_price_performance_never_invents_benchmarks() -> None:
    evidence = assess_value(
        [product(1, price="16000"), product(2, price="30000")],
        {1: {"capacity_gb": 16}, 2: {}},
    )
    assert evidence.items[0].price_per_unit == Decimal("1000.00")
    assert evidence.items[0].evidence == "derived_arithmetic"
    assert evidence.items[1].evidence == "unknown"
    assert evidence.ranking == [1]
    assert evidence.limitations


def test_price_performance_rejects_boolean_and_zero() -> None:
    evidence = assess_value([product(1)], {1: {"x": True, "y": 0, "z": -5}})
    assert evidence.items[0].price_per_unit is None


def test_upgrade_evaluation_delta_and_budget() -> None:
    assessment = evaluate_upgrade(
        snapshot({"cpu": 1}),
        snapshot({"cpu": 2}),
        {1: Decimal(10000), 2: Decimal(15000)},
        budget_rub=Decimal(12000),
    )
    assert assessment.delta.delta_rub == Decimal("5000.00")
    assert assessment.delta.direction == "increase"
    assert assessment.changed_slots == ["cpu"]
    assert assessment.constraints_met is False


def test_upgrade_evaluation_change_set_mode_and_missing_price() -> None:
    change_set = BuildChangeSet(
        proposal_id="p",
        title="t",
        reason="r",
        baseline_signature="sig",
        changes=[
            BuildChange(
                slot="cpu", operation="replace", old_product_id=1, new_product_id=2
            )
        ],
    )
    assessment = evaluate_upgrade(change_set, None, {1: Decimal(100)})
    assert assessment.delta.before_rub == Decimal(100)
    assert assessment.delta.after_rub == Decimal(0)
    assert assessment.notes


def test_money_delta_unchanged_and_percent() -> None:
    same = money_delta(Decimal(100), Decimal(100))
    assert same.direction == "unchanged"
    down = money_delta(Decimal(200), Decimal(150))
    assert down.direction == "decrease"
    assert down.percent_change == Decimal("-25.00")


def test_tradeoff_explanation_facts_and_unknowns() -> None:
    evidence = ValueEvidence(
        items=[
            ValueEvidenceItem(
                product_id=1,
                product_name="A",
                price_rub=Decimal(16000),
                characteristic_code="capacity_gb",
                characteristic_name="capacity_gb",
                amount=Decimal(16),
                measure="price_per_unit",
                price_per_unit=Decimal("1000.00"),
                evidence="derived_arithmetic",
            ),
            ValueEvidenceItem(
                product_id=2,
                product_name="B",
                price_rub=Decimal(20000),
                evidence="unknown",
            ),
        ],
        ranking=[1],
        limitations=["no benchmarks"],
    )
    summary = summarize_tradeoffs(evidence, ["цена"])
    assert any("A" in fact for fact in summary.facts)
    assert any("B" in unknown for unknown in summary.unknowns)
    assert summary.unknowns
    assert summary.recommendations
    empty = summarize_tradeoffs(ValueEvidence(), [])
    assert empty.facts == [] and empty.unknowns
