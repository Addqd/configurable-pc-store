---
name: prepare-review-change
owner: editor
script: handler.py
entrypoint: prepare_review_change
visibility: model_tool
---

# prepare-review-change

**Purpose.** Подготовить разрешённое изменение отзыва или ответа магазина.

**When to use.** Создание административной записи по переданным данным, редактирование, публикация, скрытие, ответ или удаление ответа.

**When not to use.** Подделка отзыва покупателя, смена владельца или физическое уничтожение записи.

**Inputs.** `mode: create | update, product_ref: Ref, review_ref?: Ref, fields: ReviewDelta`.

**Outputs.** `EditResult` в оболочке ToolResult.

**Algorithm.** Сверить принадлежность товару, источник, допустимые поля и версию. Для ответа показать полный итоговый текст, для очистки — удаляемую часть.

**Failure/unknown handling.** Запрещённое поле отклонить с понятным объяснением. Не применять часть запроса без согласия.

**Data provenance.** review_admin_service и разрешённые поля схемы отзыва.

**Security/ownership.** Не менять текст, автора и оценку покупателя. Не выдавать административную запись за пользовательскую.

**Tests.** Для user изменение рейтинга отклонено, ответ разрешён. Для admin редактирование и возврат текста работают.
