"""`store-consultation` — curated, verified facts about PC Builder only."""

from __future__ import annotations

from app.ai.uxo.schemas import StoreFact

# Every entry is backed by the project specification / storefront code. No
# warranty, delivery, address or policy is invented here.
STORE_FACTS: tuple[StoreFact, ...] = (
    StoreFact(
        code="identity",
        text=(
            "PC Builder — интернет-магазин компьютерных комплектующих, готовых "
            "компьютеров, мониторов и периферии."
        ),
    ),
    StoreFact(
        code="assortment",
        text=(
            "В магазине можно приобрести отдельные компоненты (процессоры, материнские "
            "платы, видеокарты, оперативную память, накопители, блоки питания, корпуса, "
            "охлаждение), готовые компьютеры, мониторы и периферию."
        ),
    ),
    StoreFact(
        code="currency",
        text="Цены в каталоге указаны в российских рублях (RUB).",
    ),
    StoreFact(
        code="availability",
        text="В каталоге показаны товары, доступные для покупки, и их наличие.",
    ),
    StoreFact(
        code="compatibility",
        text=(
            "В интерактивном конструкторе ПК совместимость комплектующих проверяется "
            "автоматически; результат — «совместимо», «несовместимо» или «неизвестно», "
            "если данных о характеристиках недостаточно."
        ),
    ),
    StoreFact(
        code="saved_builds",
        text=(
            "Собственные конфигурации можно сохранять в личном кабинете; они видны "
            "только их владельцу."
        ),
    ),
    StoreFact(
        code="assistant_scope",
        text=(
            "PC Builder AI помогает подобрать комплектующие, сравнить товары и "
            "подобрать сборку под задачи и бюджет; изменения в конструкторе "
            "применяются только после подтверждения пользователя."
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
