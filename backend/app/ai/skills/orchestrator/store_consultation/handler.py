"""`store-consultation` — curated, verified facts about PC Builder only."""

from __future__ import annotations

from app.ai.schemas import StoreFact

# Every entry is backed by the project specification / storefront code. No
# warranty, delivery, address or policy is invented here.
STORE_FACTS: tuple[StoreFact, ...] = (
    StoreFact(
        code="identity",
        text="PC Builder — магазин компьютерных комплектующих и готовых ПК.",
    ),
    StoreFact(
        code="assortment",
        text=(
            "В каталоге представлены комплектующие (процессоры, материнские платы, "
            "видеокарты, оперативная память, накопители, блоки питания, корпуса, "
            "охлаждение), готовые ПК, мониторы и периферия."
        ),
    ),
    StoreFact(
        code="currency",
        text="Цены в каталоге хранятся в российских рублях (RUB).",
    ),
    StoreFact(
        code="availability",
        text=(
            "У товара есть статус активности и количество на складе; "
            "покупать можно только активные товары в наличии."
        ),
    ),
    StoreFact(
        code="compatibility",
        text=(
            "Совместимость комплектующих проверяется сервером по документированным "
            "характеристикам; вердикт — «совместимо», «несовместимо» или «неизвестно»."
        ),
    ),
    StoreFact(
        code="saved_builds",
        text=(
            "Авторизованный пользователь может хранить до пяти приватных сохранённых сборок."
        ),
    ),
    StoreFact(
        code="assistant_scope",
        text=(
            "Ассистент PC Builder AI помогает с подбором комплектующих и не изменяет "
            "сохранённые сборки, корзину или заказы без явного действия пользователя."
        ),
    ),
)

TOPIC_KEYWORDS: dict[str, tuple[str, ...]] = {
    "identity": ("магазин", "store", "кто вы", "о вас", "about"),
    "assortment": ("ассортимент", "категори", "что прода", "categories", "catalog"),
    "currency": ("валют", "рубл", "currency", "rub"),
    "availability": ("наличи", "склад", "stock", "availability"),
    "compatibility": ("совместим", "compatibility"),
    "saved_builds": ("сохранен", "сохранён", "saved build"),
    "assistant_scope": ("что ты умеешь", "помощник", "assistant"),
}


def get_store_info(topic: str) -> list[StoreFact]:
    """Return only the verified facts relevant to `topic`; unknown topics yield []."""
    needle = (topic or "").strip().lower()
    if not needle:
        return list(STORE_FACTS)
    matched: list[StoreFact] = []
    for code, keywords in TOPIC_KEYWORDS.items():
        if any(keyword in needle for keyword in keywords):
            matched.extend(fact for fact in STORE_FACTS if fact.code == code)
    # Unknown topic: return nothing so the model answers that the info is unavailable.
    return matched
