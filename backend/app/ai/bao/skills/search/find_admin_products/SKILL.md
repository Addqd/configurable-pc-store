---
name: find-admin-products
owner: search
script: handler.py
entrypoint: find_admin_products
visibility: model_tool
---

# find-admin-products

**Purpose.** Найти и вернуть административные карточки товаров.

**When to use.** Поиск по названию, SKU, ID, категории, производителю, типу, статусу или списку.

**When not to use.** Нужна статистика либо изменение.

**Inputs.** `query?: str, product_ids?: int[], filters: ProductFilters, page: Page`.

**Outputs.** `ProductSet` в оболочке ToolResult.

**Algorithm.** Нормализовать ввод, сохранить ведущие нули SKU. Для известных ID использовать один ограниченный запрос, восстановить исходный порядок. Для текста ранжировать точные совпадения первыми.

**Failure/unknown handling.** Пустой результат отделить от сбоя. Пропущенные ID отметить. Не повторять одинаковый поиск.

**Data provenance.** product_admin_service.list_products и пакетная выборка по ID.

**Security/ownership.** Проверять статус и область админки. Не подмешивать результаты витрины.

**Tests.** Артикул 0001, два одинаковых названия, архивный товар, пропуск в списке.
