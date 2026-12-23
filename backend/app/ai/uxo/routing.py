"""Mandatory specialist responsibilities and financial-intent routing.

The routing plan is not a binding hint: `plan_required_execution` derives
deterministic *mandatory* specialist responsibilities for one customer message.

Routing contract:

* Catalog — product discovery, filtering (including numeric price filters) and
  single-product facts;
* Builder — construction, compatibility and configuration changes;
* Value — value-for-money, trade-offs, budget efficiency, comparative
  purchasing decisions and cost/benefit judgements;
* deterministic Value arithmetic — price comparison between already identified
  products (no extra provider call).

Technical/engineering questions (for example how many years a GPU will last or
performance comparison) are NOT financial: they stay with Catalog/Builder.
Simple numeric price filters ("дешевле 30 000", "до 30 000 ₽") are a catalog
operation, not a Value judgement.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from app.ai.uxo.authorization import normalize_text
from app.ai.uxo.schemas import (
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
# Longevity / engineering lifetime questions: technical, never financial.
TECHNICAL_LONGEVITY_MARKERS = (
    "на сколько лет хватит",
    "на сколько лет хватит этой",
    "сколько лет прослужит",
    "сколько лет хватит",
    "хватит ли мощности",
    "хватит ли этой видеокарты",
    "how many years will",
    "how long will it last",
    "longevity",
)
# Price comparison wording; matched against normalized text (lowercase).
PRICE_COMPARISON_RE = re.compile(
    r"сравн\w*[^.!?]{0,50}\bпо\s+цене\b"
    r"|\bсравни(?:ть)?\s+цен"
    r"|\bсравнение\s+цен"
    r"|\bна\s+сколько\b[^.!?]{0,40}\b(?:дороже|дешевле|больше|меньше)\b"
    r"|\bразниц\w*\s+в\s+цен"
    r"|\bразниц\w*\s+цен"
    r"|\b(?:что|кто|какой|какая|какое|какие)\b[^.!?]{0,40}\b(?:дешевле|дороже)\b"
    r"|\b(?:дешевле|дороже)\s+чем\b"
    r"|\bcompare\s+prices\b|\bprice\s+comparison\b|\bprice\s+difference\b"
    r"|\bwhich\s+is\s+(?:cheaper|more\s+expensive)\b"
    r"|\bhow\s+much\s+(?:more\s+expensive|cheaper)\b"
)
# Numeric price filter ("дешевле 30 000", "до 30000 ₽") — catalog, not Value.
PRICE_FILTER_RE = re.compile(
    r"\b(?:до|дешевле|не\s+дороже|в\s+пределах|under|below|less\s+than|up\s+to)\s*"
    r"\d[\d\s.,]*(?:тыс\w*|к\b|₽|руб\w*|thousand)?"
    r"|\bбюджет\w*\s*(?:до|в)\s*\d"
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
# Value-for-money / trade-off wording (Russian "выгодный" family included).
VALUE_MARKERS = (
    "выгодн",
    "соотношение цены",
    "цена/качество",
    "цена-качество",
    "цена качество",
    "best value",
    "value for money",
    "value-for-money",
    "more value",
    "most value",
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
    "собрать",
    "соберите",
    "подбери сборку",
    "подобрать сборку",
    "assemble",
    "build me",
    "new build",
    "новая сборка",
)
REVIEW_MARKERS = ("что улучшить", "improve my build", "review my build", "build review")
DISCOVERY_MARKERS = (
    "посоветуй",
    "найди",
    "найти",
    "рекоменд",
    "подбери",
    "подобрать",
    "show me",
    "recommend",
    "find ",
    "suggest",
)
COMPARISON_CONTEXT_MARKERS = (
    "из них",
    "из этих",
    "из двух",
    "между ними",
    "of them",
    "of these",
)
# An explicit request to find an identical or visually similar store product.
# A photograph alone (or one of these words alone) is not enough: both are needed.
VISUAL_SEARCH_MARKERS = (
    "похож",
    "такой же",
    "такую же",
    "такое же",
    "такие же",
    "идентичн",
    "найди так",
    "найти так",
    "подбери так",
    "что это за",
    "что за модель",
    "определи",
    "распознай",
    "по фото",
    "на фото",
    "с фото",
    "similar",
    "identical",
    "same product",
    "same model",
    "find this",
    "find a similar",
    "looks like",
    "recognize",
    "identify",
    "from the photo",
    "in the photo",
)


def wants_visual_product_search(context: ChatRequestContext) -> bool:
    """Consistent routing decision for native visual product search.

    Requires BOTH an actually validated request-scoped photograph AND an
    explicit request to find an identical or similar store product. Shared by
    the mandatory routing plan, the orchestrator enforcement and the server
    precomputation so there is exactly one decision.
    """
    if not getattr(context, "has_image_attachment", False):
        return False
    text = normalize_text(context.message or "")
    if not text:
        return False
    return any(marker in text for marker in VISUAL_SEARCH_MARKERS)


def _has(text: str, markers: tuple[str, ...]) -> bool:
    return any(marker in text for marker in markers)


def _is_price_filter(text: str) -> bool:
    """True for a plain numeric price filter without comparison wording."""
    if not PRICE_FILTER_RE.search(text):
        return False
    return not PRICE_COMPARISON_RE.search(text)


def is_financial_text(message: str) -> bool:
    text = normalize_text(message)
    if _is_price_filter(text):
        return False
    return bool(
        PRICE_COMPARISON_RE.search(text)
        or _has(text, PREMIUM_MARKERS)
        or _has(text, SAVINGS_MARKERS)
        or _has(text, UPGRADE_COST_MARKERS)
        or _has(text, VALUE_MARKERS)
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

    # Native visual product search: a component photograph with a request for an
    # identical or visually similar store product is a Catalog responsibility.
    # Qualifying visual search always takes priority over generic known-component
    # reference inference.
    if wants_visual_product_search(context):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=False,
        )
    if getattr(context, "has_image_attachment", False):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=False,
        )

    # A plain numeric price filter is a catalog search, never a Value judgement.
    if _is_price_filter(text):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=True,
        )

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

    # Technical longevity questions are engineering facts, not a money question.
    if _has(text, TECHNICAL_LONGEVITY_MARKERS):
        return RequiredExecution(
            intent="product_search",
            mandatory=("catalog",),
            requires_product_resolution=True,
        )

    # "выгоднее/выгодный": comparative purchasing decision.
    if _has(text, VALUE_MARKERS):
        comparative = has_two_products or (
            has_offered and _has(text, COMPARISON_CONTEXT_MARKERS)
        )
        if comparative:
            return RequiredExecution(
                intent="price_comparison",
                mandatory=(("value",) if has_two_products else ("catalog", "value")),
                value_mode="deterministic",
                value_operation="compare_prices",
                financial=True,
                requires_product_resolution=not has_two_products,
            )
        return RequiredExecution(
            intent="price_comparison",
            mandatory=("value", "catalog"),
            value_mode="agent",
            value_operation="budget_optimization",
            financial=True,
            requires_product_resolution=True,
        )

    # Pure arithmetic comparison over verified identities -> deterministic Value.
    if PRICE_COMPARISON_RE.search(text):
        needs_catalog = not has_two_products
        mandatory_cmp: tuple[SpecialistId, ...] = (
            ("catalog", "value") if needs_catalog else ("value",)
        )
        operation: ValueOperation = (
            "price_difference"
            if re.search(r"на\s+сколько|how\s+much", text)
            else "compare_prices"
        )
        return RequiredExecution(
            intent="price_comparison",
            mandatory=mandatory_cmp,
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
    if _has(text, PRICE_QUERY_MARKERS) or _has(text, DISCOVERY_MARKERS):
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


__all__ = [
    "RequiredExecution",
    "is_financial_text",
    "plan_required_execution",
    "wants_visual_product_search",
]
