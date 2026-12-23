---
name: compare-sales-periods
owner: analysis
script: handler.py
entrypoint: compare_sales_periods
visibility: model_tool
---

# compare-sales-periods

**Purpose.** Сравнить две сопоставимые выборки продаж.

**When to use.** Вопрос о росте или падении показателя.

**When not to use.** Сопоставление текущих цен разных артикулов.

**Inputs.** `scope: Scope, baseline: Period, current: Period, metric: SalesMetric, granularity: Grain`.

**Outputs.** `PeriodComparison` в оболочке ToolResult.

**Algorithm.** Применить одинаковые фильтры, вычислить current − baseline и процент относительно baseline. При разных длительностях указать дни и среднее в день.

**Failure/unknown handling.** При нулевой базе процент не определён. При недоступной части сравнение неполное.

**Data provenance.** overview или product_stats_detail для каждого периода.

**Security/ownership.** Обе выборки обязаны иметь одинаковую область и единицы.

**Tests.** 0 → 10, 10 → 0, февраль против марта, сравнение одного SKU.
