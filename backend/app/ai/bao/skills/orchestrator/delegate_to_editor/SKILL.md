---
name: delegate-to-editor
owner: orchestrator
script: handler.py
entrypoint: delegate_to_editor
visibility: model_tool
---

# delegate-to-editor

**Purpose.** Передать явное поручение на подготовку изменения.

**When to use.** Сотрудник назвал действие, объект или намерение создать товар.

**When not to use.** Вопрос о возможном результате, рекомендация, просьба открыть раздел.

**Inputs.** `intent: EditIntent, targets: Ref[], changes: ChangeInput, attachments: Ref[]`.

**Outputs.** `EditResult` в оболочке ToolResult.

**Algorithm.** Сверить намерение с текущим запросом, разделить создание и обновление, передать редактору проверенные цели.

**Failure/unknown handling.** Запросить отсутствующие сведения. Не достраивать поручение из отзыва.

**Data provenance.** Текущий запрос администратора, серверные ссылки и редактор.

**Security/ownership.** Подагент получает доступ только к подготовке. Не передавать поисковое фото как материал публикации.

**Tests.** «Что будет, если снизить цену?» не готовит запись. «Снизь на 5%» готовит одну.
