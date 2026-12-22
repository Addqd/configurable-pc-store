---
name: get-sales-overview
owner: analysis
script: handler.py
entrypoint: get_sales_overview
visibility: model_tool
---

# get-sales-overview

**Purpose.** Показать продажи магазина за период.

**When to use.** Нужны выручка, проданные единицы, завершённые заказы или их динамика.

**When not to use.** Запрошена конкретная позиция или её текущий остаток.

**Inputs.** `period: Period, granularity: Grain, metrics: SalesMetric[]`.

**Outputs.** `SalesOverview` в оболочке ToolResult.

**Algorithm.** Получить обзор, выбрать запрошенные показатели, сверить диапазон ряда и сводки, сохранить параметры графика.

**Failure/unknown handling.** Пустой период с успешным расчётом показать отдельно от недоступного показателя.

**Data provenance.** analytics_service.overview.

**Security/ownership.** Использовать разрешённые агрегаты без детализации покупателей.

**Tests.** Граница месяца, нулевой период, неполное окно графика.
