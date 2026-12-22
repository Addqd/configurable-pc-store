---
name: compare-catalog-prices
owner: analysis
script: handler.py
entrypoint: compare_catalog_prices
visibility: model_tool
---

# compare-catalog-prices

**Purpose.** Сопоставить цены и показать разницу.

**When to use.** Сравнение текущих цен или фактических средних цен продаж.

**When not to use.** История изменения цен при отсутствии соответствующих данных.

**Inputs.** `product_refs: Ref[], basis: PriceBasis, period?: Period`.

**Outputs.** `PriceComparison` в оболочке ToolResult.

**Algorithm.** Загрузить товары пакетом, выбрать одну основу сравнения, нормализовать валюту и посчитать разницу. Для средней цены разделить выручку позиции на проданные единицы периода.

**Failure/unknown handling.** Если продаж нет, средней цены нет. Для сравнения с нулевой ценой исключить процент.

**Data provenance.** Каталог или показатели продаж по выбранным ID.

**Security/ownership.** Не подменять магазинные цены внешними оценками. Не менять цены.

**Tests.** Уценённый товар, нулевой остаток, отсутствие продаж.
