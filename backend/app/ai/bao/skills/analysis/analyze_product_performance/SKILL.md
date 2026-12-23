---
name: analyze-product-performance
owner: analysis
script: handler.py
entrypoint: analyze_product_performance
visibility: model_tool
---

# analyze-product-performance

**Purpose.** Получить показатели и временные ряды выбранных товаров.

**When to use.** Продажи SKU, сравнение товаров, показатели после распознавания.

**When not to use.** Совпадение по фото ещё не подтверждено.

**Inputs.** `scope: ProductScope, period: Period, metrics: ProductMetric[], granularity: Grain`.

**Outputs.** `ProductPerformance` в оболочке ToolResult.

**Algorithm.** Проверить ID, для одного получить детализацию, для сравнения использовать общий ряд. Сохранить последовательность и точные фильтры.

**Failure/unknown handling.** Больше пяти линий требует выбора до пяти товаров либо отдельного табличного отчёта. Не отбрасывать хвост.

**Data provenance.** analytics_service.product_stats_detail, product_stats, comparison_timeline.

**Security/ownership.** Не считать порядок строк подтверждением идентичности товаров.

**Tests.** Один товар, пять линий, шестой товар, пустой период.
