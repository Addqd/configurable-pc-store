---
name: compose-admin-report
owner: analysis
script: handler.py
entrypoint: compose_admin_report
visibility: model_tool
---

# compose-admin-report

**Purpose.** Объединить результаты и подготовить параметры отчёта.

**When to use.** Нужна сводка из нескольких разделов или воспроизводимый подробный отчёт.

**When not to use.** Один готовый график без дополнительных секций.

**Inputs.** `sections: Ref[], scope: Scope, filters: ReportFilters`.

**Outputs.** `AdminReport` в оболочке ToolResult.

**Algorithm.** Проверить область и даты каждой секции, устранить дубли, сохранить типы разделов и фильтры для повторного расчёта на странице.

**Failure/unknown handling.** Недоступный раздел явно обозначить. Не складывать перекрывающиеся итоги.

**Data provenance.** Только зарегистрированные результаты анализа.

**Security/ownership.** В URL передаются допустимые фильтры, без текста отчёта и персональных данных.

**Tests.** Отказ одной секции, несовпадение периодов, повторное открытие отчёта.
