---
name: delegate-to-analysis
owner: orchestrator
script: handler.py
entrypoint: delegate_to_analysis
visibility: model_tool
---

# delegate-to-analysis

**Purpose.** Получить проверяемый ответ на вопрос о показателях.

**When to use.** Продажи, сравнение, цены, ассортимент, отзывы или отчёт.

**When not to use.** Поиск одной карточки, запись товара.

**Inputs.** `task: AnalysisTask, scope: Scope, filters: ReportFilters, evidence: Ref[]`.

**Outputs.** `AnalysisResult` в оболочке ToolResult.

**Algorithm.** Зафиксировать область, разрешить относительные даты один раз, передать analysis параметры и уже найденные ссылки.

**Failure/unknown handling.** Неоднозначная область требует выбора. Неполные разделы пометить отдельно.

**Data provenance.** Расчёты analysis и итоговые фильтры.

**Security/ownership.** Не интерпретировать неизвестный ID как весь магазин.

**Tests.** «Этот товар за неделю» сохраняет выбранный ID. Сбой секции не обнуляет выручку.
