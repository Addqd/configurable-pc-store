---
name: find-admin-users
owner: search
script: handler.py
entrypoint: find_admin_users
visibility: model_tool
---

# find-admin-users

**Purpose.** Найти пользователя для перехода в админку.

**When to use.** Прямая просьба о поиске пользователя.

**When not to use.** Сбор списков контактов, изменение ролей, блокировка или удаление.

**Inputs.** `lookup_ref: Ref, page: Page`.

**Outputs.** `UserMatches` в оболочке ToolResult.

**Algorithm.** Получить критерий поиска по защищённой ссылке, использовать поддерживаемый поиск и проверку ID. Вернуть краткое обозначение и фокус записи.

**Failure/unknown handling.** Для нескольких совпадений уточнить выбор по разрешённым признакам.

**Data provenance.** user_admin_service.list_users и get_user.

**Security/ownership.** Не возвращать модели контакты, пароли, хеши или данные сессий.

**Tests.** Одно совпадение даёт текст и кнопку. При двух не происходит автоперехода.
