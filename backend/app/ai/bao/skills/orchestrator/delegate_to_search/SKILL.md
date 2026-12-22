---
name: delegate-to-search
owner: orchestrator
script: handler.py
entrypoint: delegate_to_search
visibility: model_tool
---

# delegate-to-search

**Purpose.** Найти объекты для текущей задачи.

**When to use.** Нужны товары, пользователь, отзывы, события либо распознавание.

**When not to use.** Цель уже подтверждена и требуется только расчёт или правка.

**Inputs.** `task: SearchTask, refs: Ref[], filters: SearchFilters, image_ref?: Ref`.

**Outputs.** `SearchResult` в оболочке ToolResult.

**Algorithm.** Разобрать тип поиска, ограничить область, передать один пакет ссылок агенту search, зарегистрировать кандидатов.

**Failure/unknown handling.** При нескольких совпадениях вернуть needs_choice с отличиями. Не выбирать первую строку.

**Data provenance.** Результат search и реестр запроса.

**Security/ownership.** Передать лишь нужные поля и вложение текущего владельца.

**Tests.** Повторная ссылка на 8 товаров даёт один пакет. Чужая ссылка отклонена.
