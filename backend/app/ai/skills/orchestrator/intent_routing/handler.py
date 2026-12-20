"""`intent-routing` — deterministic intent hint and specialist plan.

This never performs catalog/database lookups and never overrides the model's
judgement; it provides a reproducible routing hint and is the single definition of
which specialists a plan needs.
"""

from __future__ import annotations

import re

from app.ai.schemas import ChatRequestContext, IntentDecision, IntentKind, SpecialistId

ROLLBACK_MARKERS = (
    "верни всё как было",
    "верни все как было",
    "верни как было",
    "отмени изменения",
    "restore previous",
    "rollback",
    "undo",
)
SAVED_REVIEW_MARKERS = (
    "сохранённ",
    "сохраненн",
    "мою сборку",
    "моей сборке",
    "my saved build",
    "saved build",
)
CURRENT_REVIEW_MARKERS = (
    "что улучшить",
    "что заменить",
    "текущ",
    "моей текущей",
    "улучшить в сборке",
    "current build",
    "improve my build",
)
UPGRADE_MARKERS = ("апгрейд", "обновить", "заменить", "улучшить", "upgrade")
BUILD_NEW_MARKERS = (
    "собери",
    "подбери",
    "подобрать",
    "конфигурац",
    "сборк",
    "build me",
    "assemble",
    "configure",
)
COMPARISON_MARKERS = (
    "сравн",
    "что лучше",
    "что важнее",
    "выгоднее",
    "compare",
    "versus",
    "vs",
    "better value",
)
PRICE_MARKERS = ("цена", "стоимость", "бюджет", "дешевле", "price", "budget", "cheaper")
PRODUCT_MARKERS = (
    "видеокарт",
    "процессор",
    "материнск",
    "оперативн",
    "блок питания",
    "корпус",
    "охлажден",
    "накопител",
    "ssd",
    "gpu",
    "cpu",
    "ram",
    "psu",
    "motherboard",
    "cooler",
)
STORE_MARKERS = (
    "что это за магазин",
    "о магазине",
    "доставка",
    "гаранти",
    "время работы",
    "адрес",
    "about the store",
    "delivery",
    "warranty",
    "what store",
)

# Plan per intent: which specialists are justified.
PLANS: dict[IntentKind, list[SpecialistId]] = {
    "general": [],
    "store_info": [],
    "product_search": ["catalog"],
    "build_new": ["catalog", "builder"],
    "build_review": ["builder"],
    "build_upgrade": ["catalog", "builder"],
    "price_comparison": ["catalog", "value"],
    "rollback_request": ["builder"],
}


def _has(text: str, markers: tuple[str, ...]) -> bool:
    return any(marker in text for marker in markers)


def classify_intent(request_context: ChatRequestContext) -> IntentDecision:
    """Classify one customer message into the approved intent set."""
    text = re.sub(r"\s+", " ", (request_context.message or "").lower()).strip()
    if not text:
        return IntentDecision(intent="general", plan=[], confidence="low")

    if _has(text, ROLLBACK_MARKERS):
        return IntentDecision(
            intent="rollback_request", plan=PLANS["rollback_request"], confidence="high"
        )
    if _has(text, SAVED_REVIEW_MARKERS):
        return IntentDecision(
            intent="build_review",
            plan=PLANS["build_review"],
            needs_authentication=True,
            confidence="high",
        )
    if _has(text, STORE_MARKERS) and not _has(text, PRODUCT_MARKERS):
        return IntentDecision(intent="store_info", plan=[], confidence="high")
    if _has(text, CURRENT_REVIEW_MARKERS) or (
        _has(text, UPGRADE_MARKERS) and request_context.draft is not None
    ):
        return IntentDecision(
            intent="build_upgrade", plan=PLANS["build_upgrade"], confidence="medium"
        )
    if _has(text, COMPARISON_MARKERS):
        plan: list[SpecialistId] = ["catalog", "value"]
        if _has(text, BUILD_NEW_MARKERS):
            plan = ["catalog", "builder", "value"]
        return IntentDecision(intent="price_comparison", plan=plan, confidence="medium")
    if _has(text, BUILD_NEW_MARKERS):
        return IntentDecision(
            intent="build_new", plan=PLANS["build_new"], confidence="medium"
        )
    if _has(text, PRODUCT_MARKERS) or (
        _has(text, PRICE_MARKERS) and _has(text, PRODUCT_MARKERS)
    ):
        return IntentDecision(
            intent="product_search", plan=PLANS["product_search"], confidence="medium"
        )
    return IntentDecision(intent="general", plan=[], confidence="low")
