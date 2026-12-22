---
name: get-product-editor-context
owner: editor
script: handler.py
entrypoint: get_product_editor_context
visibility: model_tool
---

# get-product-editor-context

**Purpose.** Получить данные для создания или изменения товара.

**When to use.** Требуются допустимые значения, текущие характеристики, версия или галерея.

**When not to use.** Простой просмотр каталога без редактирования.

**Inputs.** `product_ref?: Ref, product_type_id?: int, sections: EditorSection[]`.

**Outputs.** `EditorContext` в оболочке ToolResult.

**Algorithm.** Для существующего товара загрузить деталь и версию. Разрешить тип, категорию, производителя, ограничения значений, варианты и единицы.

**Failure/unknown handling.** При неизвестном типе или неоднозначном названии предложить реальные варианты.

**Data provenance.** product-options, характеристики категории, деталь товара и галерея.

**Security/ownership.** Права и версии остаются на сервере. Не создавать новые записи справочников.

**Tests.** Смена категории, размерность из трёх значений, несколько вариантов и количество.
