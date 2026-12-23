---
name: prepare-bulk-product-change
owner: editor
script: handler.py
entrypoint: prepare_bulk_product_change
visibility: model_tool
---

# prepare-bulk-product-change

**Purpose.** Подготовить одинаковую правку нескольких выбранных товаров.

**When to use.** Указана группа, условие и конкретное изменение цены, остатка, признака или другого совместимого поля.

**When not to use.** Неясные «улучши всё», массовая загрузка фото или создание дублей.

**Inputs.** `selection_ref: Ref, operation: BulkOperation, exclusions: Ref[]`.

**Outputs.** `EditResult` в оболочке ToolResult.

**Algorithm.** Зафиксировать полный набор ID на момент подготовки. Вычислить абсолютные значения для каждой строки, проверить ограничения, показать количество, исключения и раскрываемый список различий.

**Failure/unknown handling.** При превышении лимита предложить сузить фильтр. Нельзя молча ограничиться первой страницей.

**Data provenance.** Проверенная выборка и текущие версии товаров.

**Security/ownership.** На применении сверить каждую строку. Не включать появившиеся позднее товары.

**Tests.** Скидка 5% повторно не начисляется. Изменённая кем-то строка защищена.
