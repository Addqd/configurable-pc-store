"""Deterministic Value execution and mandatory-result verification.

Two execution modes for the Value responsibility:

1. **Deterministic Value execution** — pure price arithmetic over verified
   catalog identities and current prices is executed directly through the real
   Value skill handler (`compare_verified_prices`) without an extra provider
   call. The activity event reports the actual deterministic operation, never a
   fabricated agent invocation.
2. **Full Value specialist** — qualitative financial judgement (premium
   justification, workload-dependent trade-offs, budget optimization, upgrade
   savings) invokes the real Value agent through the shared suite.

`verify_value_result` rejects a successful delegation with unrelated notes or a
price snapshot alone when a comparison covering the requested products with
verified quantitative evidence is required.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

from app.ai.routing import RequiredExecution
from app.ai.schemas import (
    PriceEntry,
    PriceSnapshot,
    ProductComparison,
    ProductReference,
    ValueResult,
    ValueTask,
)
from app.ai.skills.value.price_comparison.handler import compare_verified_prices


@dataclass
class PrecomputedValue:
    result: ValueResult
    mode: Literal["deterministic", "agent"]
    operation: str
    product_ids: list[int]
    summary: str
    satisfied: bool
    missing: list[str]


def _unique_refs(refs: list[ProductReference]) -> list[ProductReference]:
    seen: set[int] = set()
    result: list[ProductReference] = []
    for ref in refs:
        if ref.product_id in seen:
            continue
        seen.add(ref.product_id)
        result.append(ref)
    return result


def deterministic_price_execution(
    refs: list[ProductReference], locale: str
) -> PrecomputedValue:
    """Execute `compare_verified_prices` directly over verified references."""
    unique = _unique_refs(refs)[:6]
    if len(unique) < 2:
        return PrecomputedValue(
            result=ValueResult(
                status="failed",
                notes=["Недостаточно подтверждённых товаров для сравнения цен"],
            ),
            mode="deterministic",
            operation="compare_verified_prices",
            product_ids=[ref.product_id for ref in unique],
            summary="",
            satisfied=False,
            missing=["insufficient_verified_products"],
        )
    comparison = compare_verified_prices(unique)
    summary: list[str] = []
    for entry in comparison.entries[:6]:
        summary.append(f"{entry.name}: {entry.price_rub} ₽ ({entry.availability})")
    if comparison.spread_rub is not None:
        prefix = (
            "Price difference" if locale == "en" else "Разница между крайними ценами"
        )
        summary.append(f"{prefix}: {comparison.spread_rub} ₽")
    if (
        locale == "en"
        and comparison.cheapest_product_id is not None
        and comparison.most_expensive_product_id is not None
    ):
        cheapest = next(
            (
                e
                for e in comparison.entries
                if e.product_id == comparison.cheapest_product_id
            ),
            None,
        )
        priciest = next(
            (
                e
                for e in comparison.entries
                if e.product_id == comparison.most_expensive_product_id
            ),
            None,
        )
        if cheapest and priciest:
            summary.append(
                f"Cheapest: {cheapest.name}; most expensive: {priciest.name}"
            )
    product_comparison = ProductComparison(
        items=unique,
        comparison=comparison,
        summary=summary[:6],
    )
    result = ValueResult(
        status="success",
        product_comparison=product_comparison,
        price_snapshot=PriceSnapshot(
            prices=[
                PriceEntry(
                    product_id=entry.product_id,
                    name=entry.name,
                    price_rub=entry.price_rub,
                    availability=entry.availability,
                )
                for entry in comparison.entries
            ]
        ),
        notes=summary[:6],
    )
    return PrecomputedValue(
        result=result,
        mode="deterministic",
        operation="compare_verified_prices",
        product_ids=[ref.product_id for ref in unique],
        summary="; ".join(summary[:6]),
        satisfied=True,
        missing=[],
    )


def build_value_task(
    required: RequiredExecution,
    message: str,
    refs: list[ProductReference],
    *,
    budget_rub: Decimal | None = None,
) -> ValueTask:
    unique = _unique_refs(refs)[:8]
    product_ids = [ref.product_id for ref in unique]
    action: Literal["prices", "compare_products", "compare_configurations", "budget"]
    if required.value_operation == "budget_optimization":
        action = "budget"
    elif required.value_operation == "upgrade_cost":
        action = "compare_configurations"
    elif product_ids:
        action = "compare_products"
    else:
        action = "prices"
    return ValueTask(
        goal=message[:400],
        action=action,
        product_ids=product_ids,
        budget_rub=budget_rub if budget_rub and budget_rub > 0 else None,
    )


def verify_value_result(
    result: ValueResult | None,
    *,
    required: RequiredExecution,
    required_product_ids: list[int],
) -> list[str]:
    """Return missing-evidence reasons for a mandatory Value requirement.

    A successful delegation with unrelated notes or a price snapshot alone does
    not satisfy a required comparison.
    """
    if not required.financial:
        return []
    if result is None:
        return ["missing_value_result"]
    if result.status in ("failed", "cancelled", "rejected", "clarification"):
        return ["value_result_not_successful"]
    if result.error is not None and result.status != "partial":
        return ["value_result_failed"]
    needed = set(required_product_ids)
    missing: list[str] = []
    comparison = result.product_comparison
    if required.value_operation in (
        "compare_prices",
        "price_difference",
        "premium_justification",
    ):
        if comparison is None or comparison.comparison is None:
            missing.append("missing_product_comparison")
        else:
            covered = {entry.product_id for entry in comparison.comparison.entries}
            if needed and not needed.issubset(
                {item.product_id for item in comparison.items}
            ):
                missing.append("comparison_missing_products")
            if needed and not needed.issubset(covered):
                missing.append("comparison_missing_prices")
            if comparison.comparison.spread_rub is None and len(needed) > 1:
                missing.append("missing_quantitative_spread")
    elif required.value_operation == "budget_optimization":
        if result.budget_assessment is None and comparison is None:
            missing.append("missing_budget_assessment")
    elif required.value_operation == "upgrade_cost":
        if (
            result.money_delta is None
            and result.build_price_comparison is None
            and comparison is None
        ):
            missing.append("missing_upgrade_cost_evidence")
    else:
        has_any = any(
            (
                result.product_comparison is not None,
                result.price_snapshot is not None,
                result.budget_assessment is not None,
                result.money_delta is not None,
                result.build_price_comparison is not None,
            )
        )
        if not has_any:
            missing.append("missing_value_evidence")
    return missing


def summarize_value_result(result: ValueResult) -> str:
    """Compact server summary for orchestrator context (never raw provider text)."""
    parts: list[str] = []
    comparison = result.product_comparison
    if comparison is not None:
        parts.extend(comparison.summary[:4])
        if comparison.comparison.spread_rub is not None:
            parts.append(f"spread_rub={comparison.comparison.spread_rub}")
    if result.money_delta is not None:
        parts.append(
            f"delta={result.money_delta.delta_rub} direction={result.money_delta.direction}"
        )
    if result.build_price_comparison is not None:
        parts.append(
            f"total_a={result.build_price_comparison.total_a} "
            f"total_b={result.build_price_comparison.total_b} "
            f"delta={result.build_price_comparison.delta_rub}"
        )
    if result.budget_assessment is not None:
        parts.append(
            f"budget={result.budget_assessment.budget_rub} "
            f"total={result.budget_assessment.total_rub} "
            f"remaining={result.budget_assessment.remaining_rub}"
        )
    if result.price_snapshot is not None and not parts:
        parts.extend(
            f"{entry.name}: {entry.price_rub} RUB"
            for entry in result.price_snapshot.prices[:4]
        )
    return "; ".join(parts)[:600]


def stored_value_from_audit(payload: dict[str, Any] | None) -> ValueResult | None:
    if not payload:
        return None
    try:
        return ValueResult.model_validate(payload)
    except Exception:
        return None


__all__ = [
    "PrecomputedValue",
    "build_value_task",
    "deterministic_price_execution",
    "stored_value_from_audit",
    "summarize_value_result",
    "verify_value_result",
]
