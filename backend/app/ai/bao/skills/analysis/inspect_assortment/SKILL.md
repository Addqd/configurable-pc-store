---
name: inspect-assortment
owner: analysis
script: handler.py
entrypoint: inspect_assortment
visibility: model_tool
---

# inspect-assortment

**Purpose.** Найти низкие остатки, слабые продажи или пробелы в карточках.

**When to use.** Запрос об остатке, продажах ниже порога, отсутствии фото, описаний или обязательных характеристик.

**When not to use.** Прогноз спроса, которого данные не позволяют построить.

**Inputs.** `kind: AuditKind, filters: ProductFilters, threshold?: int, period?: Period, page: Page`.

**Outputs.** `AssortmentReport` в оболочке ToolResult.

**Algorithm.** Для остатков использовать текущий склад. Для продаж связать выборку каталога с агрегатами, включая товары без продаж. Для заполнения сверить определения типа товара. Фильтровать до пагинации.

**Failure/unknown handling.** Если порог не задан и в панели нет установленного, уточнить его. Неполную выборку явно ограничить.

**Data provenance.** Административные товары, справочники и агрегаты продаж.

**Security/ownership.** Выборка для анализа не даёт разрешения изменить найденные записи.

**Tests.** Товар без строк продаж, архивный товар, порог ровно 5, отсутствующее фото.
