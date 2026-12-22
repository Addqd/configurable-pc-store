---
name: find-admin-events
owner: search
script: handler.py
entrypoint: find_admin_events
visibility: model_tool
---

# find-admin-events

**Purpose.** Найти доступные события админки.

**When to use.** Кто и когда менял запись, какие действия были за период.

**When not to use.** Нужны серверные логи, секреты или восстановление записи.

**Inputs.** `filters: EventFilters, page: Page`.

**Outputs.** `EventSet` в оболочке ToolResult.

**Algorithm.** Проверить фильтры по каталогу событий. Получить разрешённые строки с датой, действием, исполнителем и объектом.

**Failure/unknown handling.** Отсутствие записей описать как отсутствие найденных событий.

**Data provenance.** Сервисы /events и /events/filters.

**Security/ownership.** Отсеивать служебные поля, тела запросов и ненужные персональные данные.

**Tests.** Неизвестный тип отклонён. Фильтр объекта переносится на страницу.
