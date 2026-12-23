---
name: prepare-admin-navigation
owner: orchestrator
script: handler.py
entrypoint: prepare_admin_navigation
visibility: model_tool
---

# prepare-admin-navigation

**Purpose.** Подготовить кнопку открытия проверенного результата.

**When to use.** Нужна запись, отбор, график или отчёт.

**When not to use.** Запись в БД, произвольная ссылка, переход без результата.

**Inputs.** `destination: Destination, result_ref: Ref, focus_ref?: Ref`.

**Outputs.** `NavigationAction` в оболочке ToolResult.

**Algorithm.** Извлечь из реестра область и фактические фильтры. Сопоставить тип результата и назначение по разделу 8. Выпустить типизированное действие.

**Failure/unknown handling.** При неподдерживаемом фильтре вернуть unavailable. Не сбрасывать его молча.

**Data provenance.** Сохранённый результат инструмента и реестр маршрутов.

**Security/ownership.** Модель не задаёт путь, HTTP-метод и произвольный query.

**Tests.** Два периода переживают переход. URL из текста отзыва отброшен.
