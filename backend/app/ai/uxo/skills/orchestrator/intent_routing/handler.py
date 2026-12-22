"""`intent-routing` — deterministic intent hint and specialist plan.

This never performs catalog/database lookups and never overrides the model's
judgement; it provides a reproducible routing hint and is the single definition of
which specialists a plan needs.
"""

from __future__ import annotations

from app.ai.uxo.authorization import (
    AFFIRMATION_MARKERS,
    FULL_REPLACEMENT_MARKERS,
    MODIFY_MARKERS,
    NEW_BUILD_MARKERS,
    REFERENCE_MARKERS,
    REMOVE_MARKERS,
    REVIEW_MARKERS,
    normalize_text,
)
from app.ai.uxo.schemas import (
    ChatRequestContext,
    IntentDecision,
    IntentKind,
    SpecialistId,
)

ROLLBACK_MARKERS = (
    "верни всё как было",
    "верни все как было",
    "верни как было",
    "отмени изменения",
    "откати",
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
# Creation markers only. The bare word "сборка"/"сборку" is deliberately NOT a
# new-build marker: "засунь его в сборку" modifies the existing draft.
BUILD_NEW_MARKERS = NEW_BUILD_MARKERS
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
    """Classify one customer message into the approved intent set.

    Context-aware: a short affirmative / reference to a previously offered
    candidate modifies the current draft; the word "сборка" alone never
    classifies a request as a new build.
    """
    text = normalize_text(request_context.message or "")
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

    # A component photograph with a request to find an identical/similar store
    # product is always a Catalog task (native visual product search).
    if request_context.has_image_attachment and (
        _has(text, PRODUCT_MARKERS)
        or _has(
            text,
            (
                "похож",
                "такой же",
                "такая же",
                "аналог",
                "similar",
                "identical",
                "найди",
                "find",
                "looks like",
                "как на фото",
                "на фото",
                "эту",
                "этот",
                "this",
            ),
        )
    ):
        return IntentDecision(
            intent="product_search",
            plan=PLANS["product_search"],
            confidence="high",
        )

    resolved = request_context.resolved_reference
    conversation = request_context.conversation
    has_change_verb = _has(text, MODIFY_MARKERS) or _has(text, REMOVE_MARKERS)
    has_new_build = _has(text, BUILD_NEW_MARKERS)
    has_review = _has(text, REVIEW_MARKERS)

    if has_review and not has_change_verb and not has_new_build:
        return IntentDecision(
            intent="build_review", plan=PLANS["build_review"], confidence="medium"
        )
    if has_change_verb:
        if has_new_build and request_context.draft is None:
            return IntentDecision(
                intent="build_new", plan=PLANS["build_new"], confidence="medium"
            )
        return IntentDecision(
            intent="build_upgrade", plan=PLANS["build_upgrade"], confidence="high"
        )
    if (
        resolved is not None
        and resolved.status == "resolved"
        and (
            _has(text, AFFIRMATION_MARKERS)
            or _has(text, REFERENCE_MARKERS)
            or (conversation is not None and conversation.offered_product_ids)
        )
        and request_context.draft is not None
    ):
        return IntentDecision(
            intent="build_upgrade", plan=PLANS["build_upgrade"], confidence="medium"
        )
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
    if has_new_build:
        if _has(text, FULL_REPLACEMENT_MARKERS) or request_context.draft is None:
            return IntentDecision(
                intent="build_new", plan=PLANS["build_new"], confidence="medium"
            )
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
