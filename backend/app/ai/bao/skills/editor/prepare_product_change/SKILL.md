---
name: prepare-product-change
owner: editor
script: handler.py
entrypoint: prepare_product_change
visibility: model_tool
---

# prepare-product-change

**Purpose.** Подготовить товар или изменить любые доступные поля одной записи.

**When to use.** Создание, правка, деактивация или восстановление активности.

**When not to use.** Групповая операция, отзыв или удаление фото.

**Inputs.** `mode: create | update, product_ref?: Ref, fields: ProductDelta, add_photo_refs: Ref[]`.

**Outputs.** `EditResult` в оболочке ToolResult.

**Algorithm.** Проверить тип операции, права, поля и связанные данные. Объединить правки с текущей записью без скрытых сбросов. Для создания явно отразить значения по умолчанию. Сформировать различия и условия обратного действия.

**Failure/unknown handling.** Если обязательные поля отсутствуют, запросить их вместе. При совпадении вернуть unchanged. Конфликт SKU не превращать в обновление.

**Data provenance.** EditorContext, AdminProductCreate или AdminProductUpdate и полная схема сохранения.

**Security/ownership.** Запрещены системные поля и запись во время подготовки. Для фото нужны явная просьба и файлы администратора.

**Tests.** Создание без SKU, изменение цвета, частичная правка RAM, сохранение галереи, повторный клик.
