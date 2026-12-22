---
name: identify-admin-product-by-image
owner: search
script: handler.py
entrypoint: identify_admin_product_by_image
visibility: model_tool
---

# identify-admin-product-by-image

**Purpose.** Установить товар по предоставленной фотографии.

**When to use.** Сотрудник просит найти изображённый товар или узнать его статистику.

**When not to use.** Добавление фото в галерею, генерация, обработка, распознавание людей.

**Inputs.** `image_ref: Ref, clues?: str, filters: ProductFilters`.

**Outputs.** `ImageMatches` в оболочке ToolResult.

**Algorithm.** Из проверенного вложения извлечь видимые признаки через уже подключённое зрение DeepSeek. Сверить маркировку, тип и бренд с административным каталогом. Вернуть кандидатов с объяснением совпадений.

**Failure/unknown handling.** Если точность недостаточна, запросить SKU или выбор карточки. При недоступном зрении не симулировать анализ.

**Data provenance.** Наблюдаемые признаки и подтверждённые записи каталога.

**Security/ownership.** Не использовать поисковый файл повторно. Освободить его при любом завершении. Не загружать URL с картинки.

**Tests.** Две похожие ревизии требуют уточнения. При отмене файл освобождён, запись в галерее отсутствует.
