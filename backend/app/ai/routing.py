"""Mandatory specialist responsibilities and financial-intent routing.

The routing plan is no longer only a non-binding hint: `plan_required_execution`
derives deterministic *mandatory* specialist responsibilities for one customer
message. Financial comparison/optimization requests always require a real Value
result (either deterministic arithmetic over verified prices or the full Value
agent for qualitative judgement), covering the requested products with verified
quantitative evidence.

Semantic intent handling covers Russian and English follow-ups:

* product discovery / single price / technical comparison -> Catalog required;
* price comparison / price difference -> deterministic Value arithmetic
  (`compare_verified_prices`), Catalog only when identities need resolution;
* premium justification / value judgement / trade-offs -> full Value agent;
* budget optimization / savings / upgrade cost -> Value required, Builder and
  Catalog as necessary;
* build creation -> Builder required (Catalog/Value as necessary);
* compatibility check -> Builder required.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.ai.authorization import normalize_text
from app.ai.schemas import (
    ChatRequestContext,
    IntentKind,
    SpecialistId,
)

ValueMode = Literal["none", "deterministic", "agent"]
ValueOperation = Literal[
    "none",
    "compare_prices",
    "price_difference",
    "budget_optimization",
    "upgrade_cost",
    "premium_justification",
]


@dataclass(frozen=True)
class RequiredExecution:
    intent: IntentKind
    mandatory: tuple[SpecialistId, ...]
    value_mode: ValueMode = "none"
    value_operation: ValueOperation = "none"
    financial: bool = False
    requires_product_resolution: bool = False
    clarification: bool = False


TECHNICAL_COMPARISON_MARKERS = (
    "сравни характеристики",
    "сравнить характеристики",
    "сравни производительность",
    "сравнение характеристик",
    "что быстрее",
    "что мощнее",
    "по характеристикам лучше",
    "technical comparison",
    "compare specs",
    "compare specifications",
    "which is faster",
)
PRICE_COMPARISON_MARKERS = (
    "сравни цен",
    "сравнить цен",
    "сравнение цен",
    "сравни по цене",
    "какой дешевле",
    "какая дешевле",
    "какое дешевле",
    "какие дешевле",
    "что дешевле",
    "что из них дешевле",
    "кто дешевле",
    "на сколько",
    "дороже",
    "дешевле",
    "разница в цене",
    "разницу цен",
    "compare prices",
    "price comparison",
    "price difference",
    "which is cheaper",
    "how much more expensive",
    "how much cheaper",
)
PREMIUM_MARKERS = (
    "переплачивать",
    "переплата",
    "оправдана ли цена",
    "стоит ли доплачивать",
    "стоит ли переплачивать",
    "оправдывает ли",
    "worth the premium",
    "worth paying",
    "justify the premium",
    "is it worth paying more",
)
SAVINGS_MARKERS = (
    "сэкономить",
    "сэкономлю",
    "экономия",
    "как сэкономить",
    "save money",
    "savings",
    "save on",
    "cheaper alternative",
)
UPGRADE_COST_MARKERS = (
    "сколько я сэкономлю",
    "сколько сэкономлю",
    "стоимость апгрейда",
    "сколько стоит замена",
    "сколько стоит обновление",
    "upgrade cost",
    "cost of upgrading",
    "how much to upgrade",
)
PRICE_QUERY_MARKERS = (
    "сколько стоит",
    "цена",
    "цены",
    "стоимость",
    "почём",
    "почем",
    "price",
    "how much does",
    "how much is",
)
COMPATIBILITY_MARKERS = (
    "совместимость",
    "совместим",
    "проверь сборку",
    "проверь конфигурацию",
    "compatibility",
    "check compatibility",
    "check the build",
)
BUILD_MARKERS = (
    "собери",
    "подбери",
    "assemble",
    "build me",
    "new build",
    "новая сборка",
)
REVIEW_MARKERS = ("что улучшить", "improve my build", "review my build", "build review")


def _has(text: str, markers: tuple[str, ...]) -> bool:
    return any(marker in text for marker in markers)


def is_financial_text(message: str) -> bool:
    text = normalize_text(message)
    return _has(
        text,
        PRICE_COMPARISON_MARKERS
        + PREMIUM_MARKERS
        + SAVINGS_MARKERS
        + UPGRADE_COST_MARKERS,
    )


def plan_required_execution(context: ChatRequestContext) -> RequiredExecution:
    """Deterministic mandatory responsibility plan for one request."""
    text = normalize_text(context.message or "")
    offered = (
        list(context.conversation.offered_product_ids)
        if context.conversation is not None
        else []
    )
    resolved_id = (
        context.resolved_reference.product_id
        if context.resolved_reference is not None
        and context.resolved_reference.status == "resolved"
        else None
    )
    has_offered = len(offered) > 0
    has_two_products = len(offered) >= 2 or (
        resolved_id is not None and context.draft is not None
    )
    draft_populated = bool(
        context.draft is not None
        and any(value is not None for value in context.draft.slots.values())
    )

    if not text:
        return RequiredExecution(intent="general", mandatory=())

    # Qualitative financial judgement -> full Value specialist.
    if _has(text, PREMIUM_MARKERS):
        return RequiredExecution(
            intent="price_comparison",
            mandatory=("catalog", "value") if not has_two_products else ("value",),
            value_mode="agent",
            value_operation="premium_justification",
            financial=True,
            requires_product_resolution=not has_two_products,
        )
    if _has(text, UPGRADE_COST_MARKERS) or (
        _has(text, SAVINGS_MARKERS) and ("замен" in text or "replace" in text)
    ):
        return RequiredExecution(
            intent="price_comparison",
            mandatory=("builder", "value"),
            value_mode="agent",
            value_operation="upgrade_cost",
            financial=True,
            requires_product_resolution=not has_two_products and not draft_populated,
        )
    if _has(text, SAVINGS_MARKERS):
        return RequiredExecution(
            intent="price_comparison",
            mandatory=("value", "builder") if draft_populated else ("value", "catalog"),
            value_mode="agent",
            value_operation="budget_optimization",
            financial=True,
            requires_product_resolution=not draft_populated,
        )

    # Pure arithmetic comparison over verified identities -> deterministic Value.
    if _has(text, PRICE_COMPARISON_MARKERS):
        needs_catalog = not has_two_products
        mandatory: tuple[SpecialistId, ...] = (
            ("catalog", "value") if needs_catalog else ("value",)
        )
        operation: ValueOperation = (
            "price_difference" if "на сколько" in text else "compare_prices"
        )
        return RequiredExecution(
            intent="price_comparison",
            mandatory=mandatory,
            value_mode="deterministic",
            value_operation=operation,
            financial=True,
            requires_product_resolution=needs_catalog,
        )

    # Technical comparison is NOT a financial comparison, but still needs Catalog.
    if _has(text, TECHNICAL_COMPARISON_MARKERS):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=True,
        )

    if _has(text, BUILD_MARKERS):
        return RequiredExecution(intent="build_new", mandatory=("builder", "catalog"))

    if _has(text, COMPATIBILITY_MARKERS) or _has(text, REVIEW_MARKERS):
        return RequiredExecution(intent="build_review", mandatory=("builder",))

    # Single product price / product lookup -> Catalog required.
    if _has(text, PRICE_QUERY_MARKERS) or _has(
        text,
        ("посоветуй", "найди", "найти", "рекоменд", "show me", "recommend", "find "),
    ):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=True,
        )

    if has_offered and _has(
        text,
        (
            "какой",
            "какая",
            "какое",
            "что из",
            "which",
            "what about",
            "а сколько",
            "а какой",
        ),
    ):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=True,
        )

    return RequiredExecution(intent="general", mandatory=())


__all__ = ["RequiredExecution", "is_financial_text", "plan_required_execution"]
