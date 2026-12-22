---
name: get-admin-product
owner: search
script: handler.py
entrypoint: get_admin_product
visibility: model_tool
---

# get-admin-product

**Purpose.** Показать проверенные сведения об одном товаре.

**When to use.** Нужны характеристики, цена, остаток, фотографии или сведения для уточнения.

**When not to use.** Запрос списка или массовый перебор.

**Inputs.** `product_ref: Ref, include: ProductSection[]`.

**Outputs.** `ProductDetail` в оболочке ToolResult.

**Algorithm.** Получить товар и запрошенные секции, сохранить идентификаторы фото и фактический порядок.

**Failure/unknown handling.** Если карточка устарела, сообщить о недоступности. Не подменять ближайшей.

**Data provenance.** product_admin_service.get_product_detail и галерея товара.

**Security/ownership.** Не отдавать служебные пути и приватные данные.

**Tests.** Основное фото действительно первое. Удалённое фото отсутствует.
