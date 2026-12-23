<a id="top"></a>

<div align="center">

# 🖥️ PC Builder & Store

**PC Builder AI · Два ИИ-помощника в одном магазине**  
**PC Builder AI · Two AI assistants, one PC store**

**2** orchestrators · **6** specialists · **44** documented skills

Pydantic AI · DeepSeek · AG-UI · React 19 · TypeScript · FastAPI · PostgreSQL 18 · Redis 8 · Docker Compose

[Русский](#русский) · [English](#english) · [GitHub](https://github.com/Addqd/configurable-pc-store) · [Addqd](https://github.com/Addqd)

</div>

**Покупатель** подбирает ПК и переносит проверенную конфигурацию из чата в конструктор. **Администратор** находит товары, анализирует продажи и подтверждает изменения в каталоге. Проект полностью разработан как некоммерческая демонстрация навыков full-stack и AI-разработки.

**Shoppers** build a PC in chat and transfer a validated configuration to the builder. **Administrators** find products, analyze sales and approve catalog changes. This is a fully developed, non-commercial portfolio project demonstrating full-stack and AI engineering.

## Оглавление · Contents

| [Русский](#ru-index) | [English](#en-index) |
|---|---|
| [О проекте](#ru-about) · [Назначение и права](#ru-legal) | [Overview](#en-about) · [Purpose and rights](#en-legal) |
| **[UXO · Помощник покупателя](#ru-uxo)** | **[UXO · Shopping assistant](#en-uxo)** |
| **[BAO · Помощник администратора](#ru-bao)** | **[BAO · Admin assistant](#en-bao)** |
| [Сравнение помощников](#ru-ai) · [Общий механизм](#ru-shared) | [Assistants compared](#en-ai) · [Shared runtime](#en-shared) |
| [Магазин](#ru-store) · [Архитектура](#ru-arch) · [Технологии](#ru-tech) | [Store](#en-store) · [Architecture](#en-arch) · [Technology](#en-tech) |
| [Запуск в Docker](#ru-docker) · [Ключ модели](#ru-keys) · [Демоаккаунт](#ru-demo) | [Run with Docker](#en-docker) · [Model key](#en-keys) · [Demo account](#en-demo) |
| [Разработка](#ru-dev) · [Проверки](#ru-verify) · [Файлы](#ru-tree) | [Development](#en-dev) · [Checks](#en-verify) · [Files](#en-tree) |

---

<a id="русский"></a>

# Русский

<a id="ru-index"></a>

**Навигация по русской версии** · [English](#en-index) · [Общее оглавление](#top)

- **[Проект](#ru-about)** — [Назначение](#ru-legal) · [Границы поставки](#ru-scope) · [Права](#ru-rights)
- **[PC Builder AI](#ru-ai)** — [Параллельные запросы](#ru-shared) · [Фотографии](#ru-photos)
- **[UXO · Покупатель](#ru-uxo)** — [Устройство](#ru-uxo-how) · [Сценарии](#ru-uxo-use) · [Применение](#ru-uxo-apply) · [Навыки и код](#ru-uxo-skills)
- **[BAO · Администратор](#ru-bao)** — [Устройство](#ru-bao-how) · [Сценарии](#ru-bao-use) · [Подтверждение и отмена](#ru-bao-apply) · [Навыки и код](#ru-bao-skills)
- **[Магазин](#ru-store)** — [Конструктор](#ru-builder) · [Заказ](#ru-checkout) · [Админка](#ru-admin) · [Демоаккаунт](#ru-demo)
- **[Архитектура](#ru-arch)** — [Сервисы](#ru-services) · [Совместимость](#ru-compat) · [API](#ru-api) · [Сессии](#ru-auth) · [Redis](#ru-cache) · [Транзакции](#ru-transactions)
- **[Технологии](#ru-tech)** — [ИИ](#ru-stack-ai) · [Frontend](#ru-front) · [Backend](#ru-back) · [Инструменты и проверки](#ru-qa)
- **[Docker Compose](#ru-docker)** — [Контейнеры](#ru-docker-how) · [Загрузка](#ru-download) · [Настройка](#ru-env) · [DeepSeek](#ru-keys) · [Запуск](#ru-up) · [Остановка](#ru-down) · [Данные](#ru-data)
- **[Разработка](#ru-dev)** — [Проверка чатов](#ru-verify) · [Структура репозитория](#ru-tree)

<a id="ru-about"></a>

## Что это за проект

**PC Builder & Store — полностью разработанный интернет-магазин комплектующих и готовых ПК для демонстрации инженерных навыков. Главная функция проекта — два оркестратора PC Builder AI.** В одном приложении они решают задачи по разные стороны витрины.

**UXO** помогает выбрать комплектующие, сравнить цены и проверить сборку. Покупатель решает, что перенести в конструктор, сохранить в профиле или оформить как демонстрационный заказ. **BAO** связывает поиск по магазину, отчёты и редактор каталога. Сотрудник может пройти путь от вопроса «что плохо продаётся?» до конкретного изменения карточки, сверив данные перед записью.

Оба помощника работают с сервисами магазина. Можно проследить, как вопрос превращается в запрос к каталогу, как сервер проверяет результат и когда действие пользователя приводит к записи в PostgreSQL. [Локальная поставка](#ru-docker) запускается через Docker Compose. Публичный VPS в неё не входит.

<a id="ru-legal"></a>

## Назначение и правовая информация

> **PC Builder & Store — некоммерческий учебный проект для портфолио, созданный исключительно для демонстрации навыков проектирования и разработки программного обеспечения.** Он не является действующим магазином, не осуществляет торговлю, не принимает настоящие платежи и не приносит дохода. Сведения о покупателях, заказах, продажах, отзывах и прочих действиях в демонстрационной базе вымышлены; любые совпадения с реальными людьми или событиями случайны. Упоминания производителей, товарных знаков и моделей служат исключительно для иллюстрации интерфейса и технических сценариев, без коммерческого использования, заявления о партнёрстве или одобрении со стороны правообладателей. Права на сторонние обозначения и материалы принадлежат их владельцам.
>
> **AI-assisted development:** при реализации использовались инструменты искусственного интеллекта как вспомогательные средства разработки. Проектные требования, архитектура и ключевые технические решения определялись человеком.
>
> **Автор и правообладатель оригинальных материалов проекта — [Addqd](https://github.com/Addqd). Все права защищены.** Публичный доступ к исходному коду предоставлен для ознакомления и локальной оценки портфолио, а не как открытая лицензия на дальнейшее распространение или коммерческое использование.

<a id="ru-ai"></a>

## PC Builder AI · два оркестратора

**Что произойдёт, если попросить «поменяй SSD»?** На витрине помощник покажет, какой накопитель заменить в черновике и как изменится итог. В админке сотрудник может поменять цену этого же SSD в каталоге. У каждой операции свой адресат, набор прав и способ подтверждения.

| | [UXO · витрина](#ru-uxo) | [BAO · админка](#ru-bao) |
|---|---|---|
| Кто работает | Гость или покупатель | Администратор или владелец с действующей сессией |
| Что видит помощник | Вопрос, контекст страницы, выбор в конструкторе, разрешённые данные каталога и собственных сборок | Контекст рабочего раздела, проверенные ссылки на записи, фильтры, разрешённые показатели |
| Специалисты | Catalog · Builder · Value | Search · Analysis · Editor |
| Что делает кнопка | Применяет проверенный состав к локальному черновику | Открывает раздел с фильтрами или подтверждает конкретное изменение на сервере |
| Поток ответа | `POST /api/v1/ai/chat` → `uxo_result` | `POST /api/v1/admin/ai/chat` → `bao_result` |

Оба помощника работают в одном приложении FastAPI. В каждом есть оркестратор, который ведёт разговор, и три специалиста. Оркестратор выбирает нужные инструменты для конкретной задачи. Ответ на вопрос «Что это за магазин?» не требует запуска всей команды.

**Как читать код.** В `prompts/` лежат инструкции, которые загружает приложение. В `skills/` файл `SKILL.md` описывает назначение навыка, входы, ограничения и точку входа. Исполняемая логика находится в Python. Модель может вызвать только зарегистрированные инструменты. Например, `compare_products` открывает доступ к сравнению, а `compare_verified_prices` выполняет арифметику. Внутренние обработчики вызываются кодом приложения.

<a id="ru-uxo"></a>

## UXO · помощник покупателя

> **«Собери игровой ПК для 1440p до 170 000 ₽. Мой корпус оставь. Если получится, подбери SSD на 2 ТБ».**

Начните с корпуса в конструкторе. Укажите, что обязательно сохранить, сколько можно потратить на весь ПК и где допустим компромисс. Получив предложение, раскройте проверку совместимости и сравните итог. Если устраивает только часть подбора, уточните её в том же диалоге.

```mermaid
flowchart TD
    U["Покупатель · вопрос, черновик, фото"] --> O["UXO · задача и ограничения"]
    O --> P["Профиль магазина"]
    O --> C["Catalog · товары и наличие"]
    O --> B["Builder · состав и совместимость"]
    O --> V["Value · цены и бюджет"]
    C --> R["Проверенные результаты"]
    B --> R
    V --> R
    P --> A["Ответ UXO в чате"]
    R --> A
    A -->|Предложение| D["Просмотр состава и разницы цен"]
    D -->|Применить| K["Сервер повторно проверяет предложение"]
    K -->|Подтверждено| F["Черновик конструктора"]
    K -->|Конфликт| X["Уточнить или обновить подбор"]
```

<a id="ru-uxo-how"></a>

### Как UXO собирает ответ

1. **Разобрать запрос.** [Парсер требований](backend/app/ai/uxo/requirements.py) различает ограничения и предпочтения, приводит суммы к рублям, ёмкость к ГБ, шум к дБА. [Маршрутизация](backend/app/ai/uxo/routing.py) отличает фильтр «до 20 000 ₽» от вопроса «стоит ли доплачивать?». В первом случае нужны товары в диапазоне, во втором — финансовая оценка.
2. **Найти товары.** Catalog находит товары по названию и по ссылкам на предыдущие результаты, проверяет характеристики и наличие. Для известных идентификаторов есть пакетный `get_products_by_ids`. Поэтому для вопроса «покажи комплектующие из этой сборки» можно получить карточки одним обращением к инструменту.
3. **Собрать и проверить.** Builder работает с восемью слотами. При подборе целой сборки стоимость сохраняемых деталей входит в общий бюджет. При замене одного компонента лимит можно задать для этого слота. [Алгоритм подбора](backend/app/ai/uxo/skills/builder/pc_configuration/handler.py) использует кандидатов из каталога, а итоговый вердикт даёт [сервис совместимости](backend/app/services/compatibility.py).
4. **Посчитать разницу.** Если известны товары и нужны только цифры, [Value](backend/app/ai/uxo/value_execution.py) может выполнить расчёт без дополнительного обращения к модели. Когда нужно объяснить компромисс между ценой, объёмом и задачей, оркестратор может привлечь специалиста Value.

[Профиль магазина](backend/app/ai/uxo/prompts/store_profile.md) · [Инструкции UXO](backend/app/ai/uxo/prompts/orchestrator.md) · [Оркестратор](backend/app/ai/uxo/orchestrator.py) · [Инструменты специалистов](backend/app/ai/uxo/agents.py) · [Типы результатов](backend/app/ai/uxo/schemas.py)

<a id="ru-uxo-use"></a>

### Сценарии для покупателя

| Что спросить | Что проверить в результате |
|---|---|
| «Найди тихий кулер для моего процессора до 6 000 ₽» | Карточки каталога, цена и подтверждённые характеристики. Если уровень шума неизвестен, уточните, у каких моделей он указан. |
| «Сравни эти два SSD по цене. Сколько я доплачу за второй?» | Разница в рублях. Уточните «А что я получу за доплату?» для оценки компромиссов. |
| «Найди такой же корпус или похожий» + фото | Распознавание маркировки и внешних признаков, затем поиск среди товаров магазина. При неоднозначном совпадении сравните варианты. |
| «Замени только накопитель на 2 ТБ» | Проверьте прежний и новый SSD, остальные слоты и сумму. Повторный выбор установленной модели не требует замены. |
| «Оцени мою сохранённую сборку и предложи апгрейд» | После входа укажите сборку из своего профиля. Сравните изменения с исходным составом до применения. |

<a id="ru-uxo-apply"></a>

### Что меняет кнопка «Применить»

```mermaid
sequenceDiagram
    participant U as Покупатель
    participant C as Чат и конструктор
    participant S as FastAPI
    U->>C: Применить предложение
    C->>S: POST /api/v1/ai/proposals/validate
    S-->>C: Проверенный состав, цена, состояние
    alt Требуется подтверждение замены
        C-->>U: Показать затронутые слоты
        U->>C: Подтвердить или отменить
    end
    opt Изменение подтверждено и черновик обновлён
        C->>S: POST /api/v1/ai/proposals/applied
        S-->>C: Подтверждение состояния
    end
```

Сервер находит [зарегистрированное предложение](backend/app/ai/uxo/proposals.py) по непрозрачному идентификатору и проверяет владельца. Список разрешённых изменений берётся из серверной записи. [Клиент](frontend/src/features/ai-chat/applyProposal.ts) сверяет актуальный черновик с предложением и различает повторное применение, восстановление и конфликт. Если запрос подтверждения не дошёл, уже внесённое локальное изменение сохраняется.

**Сохранить сборку, добавить в корзину и оформить заказ — три отдельных действия.** Для [отмены](frontend/src/features/ai-chat/undoProposal.ts) клиент хранит до пяти снимков предыдущего выбора в текущей сессии. Для возврата к старому составу проверяется, к какому черновику относилось изменение.

<a id="ru-uxo-skills"></a>

### Навыки UXO и примеры из кода

**Как создаются агенты.** Три специалиста и оркестратор используют один объект модели. Для каждого запроса создаётся собственный контекст `UXODeps`.

[`uxo/orchestrator.py`](backend/app/ai/uxo/orchestrator.py)

```python
def create_agent_suite(model: Model) -> AgentSuite:
    """Build all four agents around one shared model instance."""
    catalog = build_catalog_agent(model)
    builder = build_builder_agent(model)
    value = build_value_agent(model)
    orchestrator = build_orchestrator(model, catalog, builder, value)
    return AgentSuite(
        orchestrator=orchestrator, catalog=catalog, builder=builder, value=value
    )
```

**Два уровня проверки.** Обработчик `check_build_selection` передаёт выбранные ID в тот же сервис, что и обычный конструктор. Затем он отдельно отмечает незаполненные слоты. Подходящий SSD ещё не подтверждает совместимость всего ПК.

[`uxo/skills/builder/compatibility_analysis/handler.py`](backend/app/ai/uxo/skills/builder/compatibility_analysis/handler.py)

```python
result = compatibility_service.check_selections(deps.db, clean)
report = map_compatibility_result(result)
```

**Как считается разница в цене.** Обработчик `compare_verified_prices` убирает дубликаты по ID и сортирует позиции. Он считает процент от меньшей цены. Если две подтверждённые цены составляют 12 000 и 15 000 ₽, разница равна **3 000 ₽, или 25%**. При нулевой базе процент остаётся неопределённым. Это пример расчёта, а не текущие цены каталога.

[`uxo/skills/value/price_comparison/SKILL.md`](backend/app/ai/uxo/skills/value/price_comparison/SKILL.md)

```yaml
name: price-comparison
owner: value
script: handler.py
entrypoint: compare_verified_prices
visibility: model_tool
```

Обёртка `compare_products` передаёт обработчику подтверждённые ссылки на товары. На выходе — `PriceComparison` с отсортированными ценами и разницей в рублях и процентах.

[`uxo/skills/value/price_comparison/handler.py`](backend/app/ai/uxo/skills/value/price_comparison/handler.py)

```python
cheapest = entries[0]
priciest = entries[-1]
spread = (priciest.price_rub - cheapest.price_rub).quantize(Decimal("0.01"))
percent: Decimal | None = None
if cheapest.price_rub > 0:
    percent = (spread / cheapest.price_rub * Decimal(100)).quantize(Decimal("0.01"))
```

<details>
<summary><strong>Все 22 навыка · UXO · SKILL.md → Python</strong></summary>

В таблице указана видимость из описания навыка. `model_tool` обозначает инструмент для модели, `internal_only` — внутренний вызов приложения. Доступность в конкретном запуске определяет регистрация инструментов.

| Роль | Описание навыка | Точка входа по SKILL.md | Видимость |
|---|---|---|---|
| Orchestrator | [agent-coordination](backend/app/ai/uxo/skills/orchestrator/agent_coordination/SKILL.md) | [`execute_plan`](backend/app/ai/uxo/skills/orchestrator/agent_coordination/handler.py) | `internal_only` |
| Orchestrator | [conversation-management](backend/app/ai/uxo/skills/orchestrator/conversation_management/SKILL.md) | [`prepare_context`](backend/app/ai/uxo/skills/orchestrator/conversation_management/handler.py) | `internal_only` |
| Orchestrator | [intent-routing](backend/app/ai/uxo/skills/orchestrator/intent_routing/SKILL.md) | [`classify_intent`](backend/app/ai/uxo/skills/orchestrator/intent_routing/handler.py) | `internal_only` |
| Orchestrator | [response-composition](backend/app/ai/uxo/skills/orchestrator/response_composition/SKILL.md) | [`compose_response`](backend/app/ai/uxo/skills/orchestrator/response_composition/handler.py) | `internal_only` |
| Orchestrator | [store-consultation](backend/app/ai/uxo/skills/orchestrator/store_consultation/SKILL.md) | [`get_store_info`](backend/app/ai/uxo/skills/orchestrator/store_consultation/handler.py) | `model_tool` |
| Catalog | [product-filtering](backend/app/ai/uxo/skills/catalog/product_filtering/SKILL.md) | [`filter_candidates`](backend/app/ai/uxo/skills/catalog/product_filtering/handler.py) | `internal_only` |
| Catalog | [product-identification](backend/app/ai/uxo/skills/catalog/product_identification/SKILL.md) | [`resolve_product_identity`](backend/app/ai/uxo/skills/catalog/product_identification/handler.py) | `model_tool` |
| Catalog | [product-recommendation](backend/app/ai/uxo/skills/catalog/product_recommendation/SKILL.md) | [`rank_candidates`](backend/app/ai/uxo/skills/catalog/product_recommendation/handler.py) | `internal_only` |
| Catalog | [product-search](backend/app/ai/uxo/skills/catalog/product_search/SKILL.md) | [`search_catalog`](backend/app/ai/uxo/skills/catalog/product_search/handler.py) | `model_tool` |
| Catalog | [specification-analysis](backend/app/ai/uxo/skills/catalog/specification_analysis/SKILL.md) | [`extract_verified_specs`](backend/app/ai/uxo/skills/catalog/specification_analysis/handler.py) | `model_tool` |
| Catalog | [visual-product-search](backend/app/ai/uxo/skills/catalog/visual_product_search/SKILL.md) | [`search_products_by_image`](backend/app/ai/uxo/skills/catalog/visual_product_search/handler.py) | `model_tool` |
| Builder | [build-diff](backend/app/ai/uxo/skills/builder/build_diff/SKILL.md) | [`diff_builds`](backend/app/ai/uxo/skills/builder/build_diff/handler.py) | `internal_only` |
| Builder | [build-review](backend/app/ai/uxo/skills/builder/build_review/SKILL.md) | [`review_build`](backend/app/ai/uxo/skills/builder/build_review/handler.py) | `model_tool` |
| Builder | [build-rollback](backend/app/ai/uxo/skills/builder/build_rollback/SKILL.md) | [`reverse_change_set`](backend/app/ai/uxo/skills/builder/build_rollback/handler.py) | `model_tool` |
| Builder | [build-upgrade](backend/app/ai/uxo/skills/builder/build_upgrade/SKILL.md) | [`propose_upgrades`](backend/app/ai/uxo/skills/builder/build_upgrade/handler.py) | `model_tool` |
| Builder | [compatibility-analysis](backend/app/ai/uxo/skills/builder/compatibility_analysis/SKILL.md) | [`check_build_selection`](backend/app/ai/uxo/skills/builder/compatibility_analysis/handler.py) | `model_tool` |
| Builder | [pc-configuration](backend/app/ai/uxo/skills/builder/pc_configuration/SKILL.md) | [`construct_build`](backend/app/ai/uxo/skills/builder/pc_configuration/handler.py) | `internal_only` |
| Value | [budget-optimization](backend/app/ai/uxo/skills/value/budget_optimization/SKILL.md) | [`optimize_within_budget`](backend/app/ai/uxo/skills/value/budget_optimization/handler.py) | `model_tool` |
| Value | [price-comparison](backend/app/ai/uxo/skills/value/price_comparison/SKILL.md) | [`compare_verified_prices`](backend/app/ai/uxo/skills/value/price_comparison/handler.py) | `model_tool` |
| Value | [price-performance](backend/app/ai/uxo/skills/value/price_performance/SKILL.md) | [`assess_value`](backend/app/ai/uxo/skills/value/price_performance/handler.py) | `model_tool` |
| Value | [tradeoff-explanation](backend/app/ai/uxo/skills/value/tradeoff_explanation/SKILL.md) | [`summarize_tradeoffs`](backend/app/ai/uxo/skills/value/tradeoff_explanation/handler.py) | `internal_only` |
| Value | [upgrade-evaluation](backend/app/ai/uxo/skills/value/upgrade_evaluation/SKILL.md) | [`evaluate_upgrade`](backend/app/ai/uxo/skills/value/upgrade_evaluation/handler.py) | `model_tool` |

</details>

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-bao"></a>

## BAO · помощник администратора

> **«Найди SSD, у которых осталось меньше пяти штук. Покажи, как они продавались в прошлом месяце. Открой график для выбранных моделей».**

Откройте `/admin` с правами администратора или владельца. Сначала сузьте выборку и проверьте товары. Затем запросите показатель за конкретные даты. Из чата можно перейти к соответствующему разделу с теми же фильтрами. Изменение цены или карточки начинается с отдельного предложения, которое можно проверить перед записью.

```mermaid
flowchart TD
    U["Сотрудник в админке"] --> R["FastAPI · сессия и права"]
    R --> O["BAO"]
    O --> S["Search · записи и ссылки"]
    O --> A["Analysis · метрики и периоды"]
    O --> E["Editor · проверка полей"]
    S --> T["Ответ и переход с фильтрами"]
    A --> T
    E --> P["Предложение · до и после"]
    P -->|Отклонить| D["Закрыть без записи"]
    P -->|Применить| X["Права, версия и текущее состояние"]
    X -->|Успех| W["Сервис магазина и транзакция"]
    X -->|Конфликт| C["Обновить данные"]
    W --> I["Обновление затронутых представлений"]
```

<a id="ru-bao-how"></a>

### Как BAO связывает поиск, аналитику и редактор

1. **Сессия определяет права.** [Административный роутер](backend/app/api/admin/__init__.py) проверяет вход. [Слой полномочий](backend/app/ai/bao/authorization.py) различает доступ к каталогу, отзывам, пользователям, событиям и аналитике. Ввод роли в чате не меняет права.
2. **Search фиксирует найденное.** Поиск по SKU, названию или фото возвращает данные и ссылки `Ref`. [Реестр ссылок](backend/app/ai/bao/references.py) привязывает их к сотруднику и ограничивает срок действия. Следующий шаг может использовать точную выборку. Для поиска аккаунта сервер заменяет распознанный контакт ссылкой до обращения к модели.
3. **Analysis задаёт рамки сравнения.** Для магазина или выбранных продуктов указываются метрика и период. Обработчики возвращают данные, применённые фильтры и ограничения. Инструмент `prepare_admin_navigation` готовит переход к одному из разрешённых экранов. [Клиент](frontend/src/features/ai-chat/bao/adminNavigation.ts) сам строит адрес и проверяет параметры.
4. **Editor готовит разницу.** Он запрашивает контекст редактирования, сверяет поля со [схемами](backend/app/ai/bao/schemas.py) и формирует состояние до и после. Пропущенные поля остаются без изменений. Для очистки предусмотрены явные команды. Запись проходит через [исполнитель BAO](backend/app/ai/bao/execution.py) после действия сотрудника.

[Профиль панели](backend/app/ai/bao/prompts/admin_profile.md) · [Инструкции BAO](backend/app/ai/bao/prompts/orchestrator.md) · [Правила переходов](backend/app/ai/bao/prompts/ui_actions.md) · [Оркестратор](backend/app/ai/bao/orchestrator.py) · [Регистрация инструментов](backend/app/ai/bao/agents.py)

<a id="ru-bao-use"></a>

### Сценарии для администратора

| Задача | Запрос | Что увидит сотрудник |
|---|---|---|
| Товар | «Найди товар по артикулу …» | Карточка товара и переход к отфильтрованному списку. Подставьте реальный SKU из каталога. |
| Фото и статистика | «Что за корпус на снимке? Покажи его продажи за ноябрь 2026 года» | Сначала кандидаты. При неоднозначном совпадении выберите точную модель, затем откройте её график. |
| Качество каталога | «Какие видеокарты остались без фото или описания?» | Выборка карточек для проверки. При необходимости уточните тип пропуска. |
| Продажи | «Сравни выручку за сентябрь и октябрь 2026 года» | Суммы, разница, процент при ненулевой базе и ограничения сравнения. Для демо выберите даты, за которые есть данные. |
| Отзывы | «Покажи отзывы без ответа. Подготовь ответ магазина на первый» | Переход к отфильтрованным отзывам, затем предложение с текстом ответа. Публикация требует подтверждения. |
| Пользователь и события | «Найди пользователя по логину …» или «Покажи неуспешные действия за неделю» | Краткий ответ и кнопка перехода к записи или журналу. Поиск пользователя не даёт инструменту права менять роли. |
| Новая позиция | «Создай карточку SSD. Какие данные ещё нужны?» | Запрос недостающих полей, затем предложение. Для фото приложите свои файлы и явно попросите добавить их. |
| Групповая правка | «Для выбранных моделей снизь цену на 5%» | До 50 зафиксированных позиций за операцию. Проверьте перечень и новые цены перед подтверждением. |

Для одного товара доступны поля `ProductDelta`, включая название, SKU, адресный идентификатор `slug`, тип, производителя, цену, остаток, активность, описание, цвет и характеристики. [Групповая операция](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/handler.py) меняет одно поле из `price`, `stock_quantity`, `on_sale` и `is_active`. Процентная скидка относится к цене.

<a id="ru-bao-apply"></a>

### Подтверждение, отмена и повторная попытка

Все маршруты в таблице используют `POST` и префикс `/api/v1/admin/ai/proposals`. [Обработчики API](backend/app/api/admin/ai.py) и [клиент панели](frontend/src/features/ai-chat/bao/adminApi.ts) разделяют чтение состояния и действия.

| Маршрут | Назначение |
|---|---|
| `/state` | Сверить состояние предложений с текущими записями. |
| `/{proposal_id}/apply` | Применить проверенные целевые значения. Повтор с тем же `transition_id` и действием возвращает сохранённый результат. |
| `/{proposal_id}/undo` | Проверить текущие значения и выполнить поддерживаемую обратную операцию. |
| `/{proposal_id}/discard` | Отказаться от неприменённого предложения и освободить его вложения. |

```mermaid
sequenceDiagram
    participant A as Администратор
    participant C as Чат BAO
    participant P as API предложений
    participant S as Сервис магазина
    A->>C: Подготовить изменение цены
    C-->>A: Показать товар и обе цены
    alt Отклонить
        C->>P: discard
        P-->>C: Предложение закрыто
    else Применить
        C->>P: apply + transition_id
        P->>S: Проверить доступ и текущее состояние
        alt Данные изменились
            S-->>P: Конфликт
            P-->>C: Обновить предложение
        else Изменение допустимо
            S-->>P: Результат записи
            P-->>C: Состояние и список invalidated
            C-->>A: Обновлённые данные
        end
    end
```

**Пример конфликта.** Пока открыта карточка со скидкой, другой сотрудник правит цену. На сервере проверяются ревизия предложения и текущие данные. При конфликте обновите выборку и посмотрите, какие позиции изменились. Для групповой операции возможен частичный результат. После успешной записи [клиент обновляет затронутые запросы](frontend/src/features/ai-chat/bao/adminCacheInvalidation.ts) по списку `invalidated`.

**Что означает отмена.** Созданный товар снимается с публикации, а созданный административный отзыв скрывается. Для восстановления удалённой фотографии нужна доступная резервная копия. Срок и доступность операции определяет сервер.

<a id="ru-bao-skills"></a>

### Навыки BAO и примеры из кода

**Интерфейс оркестратора.** BAO регистрирует три делегирования и один инструмент навигации. Результат специалиста содержит данные, подтверждающие сведения, ссылки, фильтры и предупреждения. Так интерфейс получает структурированные данные для кнопок.

[`bao/orchestrator.py`](backend/app/ai/bao/orchestrator.py)

```python
agent.tool(delegate_to_search)
agent.tool(delegate_to_analysis)
agent.tool(delegate_to_editor)
agent.tool(prepare_admin_navigation)
return agent
```

**Аналитика без ложного процента.** Если в первом периоде выручка была нулевой, а во втором составила 50 000 ₽, абсолютный прирост известен. Рассчитать процент от нуля нельзя. Навык `compare_sales_periods` сообщает об этом явно.

[`bao/skills/analysis/compare_sales_periods/SKILL.md`](backend/app/ai/bao/skills/analysis/compare_sales_periods/SKILL.md)

```yaml
name: compare-sales-periods
owner: analysis
script: handler.py
entrypoint: compare_sales_periods
visibility: model_tool
```

Обе выборки должны относиться к тем же товарам и показателю. Для периодов разной длины `PeriodComparison` позволяет сопоставить и среднее за день.

[`bao/skills/analysis/compare_sales_periods/handler.py`](backend/app/ai/bao/skills/analysis/compare_sales_periods/handler.py)

```python
change = current_value - base_value
percent: Decimal | None = None
note = ""
if base_value == 0:
    note = "baseline is zero; the percentage change is undefined"
    limitations.append("percentage_change_undefined_zero_baseline")
else:
    percent = (change / base_value * 100).quantize(Decimal("0.01"))
```

**Граница модерации.** Автор, оценка и текст покупательского отзыва защищены. Сотрудник может подготовить ответ магазина, изменить публикацию и дату показа. Для отзывов, созданных администрацией, действуют отдельные правила.

[`bao/skills/editor/prepare_review_change/handler.py`](backend/app/ai/bao/skills/editor/prepare_review_change/handler.py)

```python
if review_row.source != "admin":
    forbidden = sorted(provided & CUSTOMER_CONTENT_FIELDS)
    if forbidden:
        return ToolResult[EditResult](
            status="forbidden",
            warnings=["customer_review_content_is_read_only"],
            applied_filters={"forbidden_fields": forbidden},
            data=EditResult(summary="Customer review content cannot be edited"),
        )
```

<details>
<summary><strong>Все 22 навыка · BAO · SKILL.md → Python</strong></summary>

В таблице указана видимость из описания навыка. `model_tool` обозначает инструмент для модели, `internal_only` — внутренний вызов приложения. Доступность в конкретном запуске определяет регистрация инструментов.

| Роль | Описание навыка | Точка входа по SKILL.md | Видимость |
|---|---|---|---|
| Orchestrator | [delegate-to-analysis](backend/app/ai/bao/skills/orchestrator/delegate_to_analysis/SKILL.md) | [`delegate_to_analysis`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [delegate-to-editor](backend/app/ai/bao/skills/orchestrator/delegate_to_editor/SKILL.md) | [`delegate_to_editor`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [delegate-to-search](backend/app/ai/bao/skills/orchestrator/delegate_to_search/SKILL.md) | [`delegate_to_search`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [prepare-admin-navigation](backend/app/ai/bao/skills/orchestrator/prepare_admin_navigation/SKILL.md) | [`prepare_admin_navigation`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Search | [find-admin-events](backend/app/ai/bao/skills/search/find_admin_events/SKILL.md) | [`find_admin_events`](backend/app/ai/bao/skills/search/find_admin_events/handler.py) | `model_tool` |
| Search | [find-admin-products](backend/app/ai/bao/skills/search/find_admin_products/SKILL.md) | [`find_admin_products`](backend/app/ai/bao/skills/search/find_admin_products/handler.py) | `model_tool` |
| Search | [find-admin-reviews](backend/app/ai/bao/skills/search/find_admin_reviews/SKILL.md) | [`find_admin_reviews`](backend/app/ai/bao/skills/search/find_admin_reviews/handler.py) | `model_tool` |
| Search | [find-admin-users](backend/app/ai/bao/skills/search/find_admin_users/SKILL.md) | [`find_admin_users`](backend/app/ai/bao/skills/search/find_admin_users/handler.py) | `model_tool` |
| Search | [get-admin-product](backend/app/ai/bao/skills/search/get_admin_product/SKILL.md) | [`get_admin_product`](backend/app/ai/bao/skills/search/get_admin_product/handler.py) | `model_tool` |
| Search | [identify-admin-product-by-image](backend/app/ai/bao/skills/search/identify_admin_product_by_image/SKILL.md) | [`identify_admin_product_by_image`](backend/app/ai/bao/skills/search/identify_admin_product_by_image/handler.py) | `model_tool` |
| Analysis | [analyze-product-performance](backend/app/ai/bao/skills/analysis/analyze_product_performance/SKILL.md) | [`analyze_product_performance`](backend/app/ai/bao/skills/analysis/analyze_product_performance/handler.py) | `model_tool` |
| Analysis | [analyze-reviews](backend/app/ai/bao/skills/analysis/analyze_reviews/SKILL.md) | [`analyze_reviews`](backend/app/ai/bao/skills/analysis/analyze_reviews/handler.py) | `model_tool` |
| Analysis | [compare-catalog-prices](backend/app/ai/bao/skills/analysis/compare_catalog_prices/SKILL.md) | [`compare_catalog_prices`](backend/app/ai/bao/skills/analysis/compare_catalog_prices/handler.py) | `model_tool` |
| Analysis | [compare-sales-periods](backend/app/ai/bao/skills/analysis/compare_sales_periods/SKILL.md) | [`compare_sales_periods`](backend/app/ai/bao/skills/analysis/compare_sales_periods/handler.py) | `model_tool` |
| Analysis | [compose-admin-report](backend/app/ai/bao/skills/analysis/compose_admin_report/SKILL.md) | [`compose_admin_report`](backend/app/ai/bao/skills/analysis/compose_admin_report/handler.py) | `model_tool` |
| Analysis | [get-sales-overview](backend/app/ai/bao/skills/analysis/get_sales_overview/SKILL.md) | [`get_sales_overview`](backend/app/ai/bao/skills/analysis/get_sales_overview/handler.py) | `model_tool` |
| Analysis | [inspect-assortment](backend/app/ai/bao/skills/analysis/inspect_assortment/SKILL.md) | [`inspect_assortment`](backend/app/ai/bao/skills/analysis/inspect_assortment/handler.py) | `model_tool` |
| Editor | [get-product-editor-context](backend/app/ai/bao/skills/editor/get_product_editor_context/SKILL.md) | [`get_product_editor_context`](backend/app/ai/bao/skills/editor/get_product_editor_context/handler.py) | `model_tool` |
| Editor | [prepare-bulk-product-change](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/SKILL.md) | [`prepare_bulk_product_change`](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/handler.py) | `model_tool` |
| Editor | [prepare-gallery-change](backend/app/ai/bao/skills/editor/prepare_gallery_change/SKILL.md) | [`prepare_gallery_change`](backend/app/ai/bao/skills/editor/prepare_gallery_change/handler.py) | `model_tool` |
| Editor | [prepare-product-change](backend/app/ai/bao/skills/editor/prepare_product_change/SKILL.md) | [`prepare_product_change`](backend/app/ai/bao/skills/editor/prepare_product_change/handler.py) | `model_tool` |
| Editor | [prepare-review-change](backend/app/ai/bao/skills/editor/prepare_review_change/SKILL.md) | [`prepare_review_change`](backend/app/ai/bao/skills/editor/prepare_review_change/handler.py) | `model_tool` |

</details>

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-shared"></a>

## Что происходит во время диалога

У чата два вида результата. Текст появляется по мере генерации. Для карточек товаров, переходов к отчётам и кнопок подтверждения сервер отдельно передаёт типизированные данные. Если в ответе написано «цена изменена», для обновления интерфейса всё равно нужен результат операции от API.

| Уровень | Как устроен |
|---|---|
| Транспорт | UXO использует `HttpAgent` из AG-UI. В BAO [`streamAdminChat`](frontend/src/features/ai-chat/bao/adminApi.ts) читает события через авторизованный запрос. Оба потока используют SSE. |
| Контекст | У [витрины](frontend/src/features/ai-chat/aiChatStore.ts) и [админки](frontend/src/features/ai-chat/bao/adminChatStore.ts) отдельные хранилища Zustand. Для истории UXO используется `sessionStorage`. Для гостя сервер проверяет подписанную HttpOnly cookie `pc_ai_guest`. |
| Выполнение | [Контекст запуска](backend/app/ai/shared/run_context.py) и [бюджет](backend/app/ai/shared/budget.py) отделяют параллельные диалоги. Время, обращения к модели и вызовы инструментов ограничиваются в пределах запуска. |
| Предложения | [UXO](backend/app/ai/uxo/proposals.py) и [BAO](backend/app/ai/bao/proposals.py) держат отдельные реестры в памяти процесса. По умолчанию в каждом до 256 записей со сроком жизни 30 минут. Перезапуск может сделать старую кнопку недействительной. |

**Параллельные запросы.** [Контроллер нагрузки](backend/app/ai/shared/concurrency.py) отдельно ограничивает активные диалоги и одновременные обращения к провайдеру. По умолчанию на процесс доступно 16 запусков и 24 обращения к модели одновременно. В каждом лимите одно место зарезервировано для BAO. До 32 запросов могут ждать допуска до двух секунд. Внутри запуска ожидание слота провайдера ограничено 15 секундами. Это пределы одновременной работы, а не число сообщений в минуту.

**Что увидит пользователь.** Повторный запуск в уже занятом диалоге того же владельца может вернуть `409`. Если на входе исчерпана ёмкость, сервер может вернуть `503`. Отложенной обработки после отказа нет. Данные магазина живут в PostgreSQL, Redis ускоряет чтение. Реестры предложений и лимиты процесса не синхронизируются между репликами. Это важно при масштабировании за пределы локальной поставки.

<a id="ru-photos"></a>

### Поиск по фото и публикация

**«Найди похожий корпус»** и **«Добавь это фото в карточку»** запускают разные операции. Назначение `purpose` проходит от формы до API. В обоих случаях [обработчик изображений](backend/app/ai/shared/image_input.py) определяет формат и декодирует файл с помощью Pillow. Для чата допустимы JPEG, PNG и WebP, до 5 МиБ на изображение, до 8192 пикселей по каждой стороне и до 24 млн пикселей в сумме.

- **Поиск.** Приложите один снимок. Укажите важные детали, например «нужна белая версия с сетчатой панелью». Сверьте предложенные модели по характеристикам. Визуальное сходство не доказывает совпадение артикула. Поисковый снимок освобождается после обработки и не попадает в галерею.
- **Публикация через BAO.** Выберите конкретный товар и явно попросите добавить до двух своих фотографий. [Хранилище вложений](backend/app/ai/bao/attachments.py) удерживает файлы для [предложения редактора](backend/app/ai/bao/skills/editor/prepare_gallery_change/handler.py) до подтверждения, отказа или истечения срока. После применения в галерее остаются опубликованные изображения. Помощник сам фотографии не генерирует.

> Для визуального поиска нужна модель с поддержкой изображений. Локальный запуск магазина не делает модель локальной. Содержимое запроса может уйти внешнему провайдеру. Используйте демонстрационные данные и фотографии, которыми имеете право делиться.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-store"></a>

## Возможности магазина

| Раздел | Что можно сделать |
|---|---|
| **PC Builder AI · UXO** | Найти товар по фото, сравнить варианты и перенести подбор в конструктор. |
| **PC Builder AI · BAO** | Найти записи, открыть отчёт с фильтрами и подготовить изменения в админке. |
| **Главная страница** | Перейти к подбору комплектующих, готовым конфигурациям и конструктору через информационные блоки и подборки товаров. |
| **Каталог** | Найти товар по названию, воспользоваться подсказками поиска, отфильтровать предложения по категориям, производителям и характеристикам, отсортировать результаты и перейти между страницами. |
| **Страница товара** | Посмотреть фотографии, описание, цену, наличие, технические характеристики, рейтинг и отзывы; добавить товар в корзину или воспользоваться действием «Купить сейчас». |
| **Готовые ПК** | Просмотреть предварительно сформированные конфигурации как товары каталога. |
| **Конструктор** | Выбрать комплектующие для своей сборки, увидеть общую стоимость, запросить проверку совместимости, сохранить конфигурацию и при выполнении условий добавить её в корзину. |
| **Корзина** | Собрать отдельные товары и комплектации, изменить количество и состав заказа, увидеть сумму и завершить демонстрационное оформление. |
| **Учётная запись** | Зарегистрироваться, войти по имени пользователя или email, изменить данные и пароль, управлять сохранёнными сборками, избранным и отзывами. |
| **Мои заказы** | Посмотреть историю оформленных заказов, включая сохранённый состав покупки и цены на момент оформления. |
| **Отзывы** | Читать опубликованные отзывы, оставлять отзыв о приобретённом товаре, редактировать и удалять собственные записи, видеть ответы магазина. |
| **Настройки интерфейса** | Переключаться между русским и английским языками, светлой и тёмной темами; просматривать цены в предусмотренных интерфейсом валютах. |

<a id="ru-builder"></a>

### Как пользоваться конструктором

В конструкторе пользователь последовательно выбирает процессор, материнскую плату, видеокарту, оперативную память, накопитель, блок питания, корпус и охлаждение. Любую позицию можно заменить или убрать; общая стоимость пересчитывается.

Проверка запускается отдельно и выполняется на сервере. Система сопоставляет только характеристики, для которых имеются достоверные данные: например, сокеты CPU и платы, тип оперативной памяти, поддерживаемые форм-факторы, разъёмы и некоторые ограничения питания. **Несовместимость**, **совместимость** и **недостаток данных** различаются; отсутствующие параметры не угадываются. Проверка не гарантирует, что учтены все физические размеры и нюансы конкретной аппаратной конфигурации.

Неполную сборку можно сохранить для продолжения работы. Для добавления сборки в корзину интерфейс требует полный набор компонентов и успешную проверку совместимости; сервер повторно проверяет существенные условия при операциях с корзиной и заказом. Сохранённые конфигурации доступны в разделе **«Мои сборки»**.

<a id="ru-checkout"></a>

### Что происходит при оформлении заказа

1. Покупатель добавляет товары или проверенную сборку в корзину либо выбирает «Купить сейчас».
2. Сервер проверяет доступность товаров, актуальные цены и условия оформления; для сборки дополнительно проверяет её состав.
3. Демонстрационный заказ сохраняется в PostgreSQL вместе со снимком состава и стоимости покупки.
4. Пользователь видит запись в личной истории заказов; администратор — соответствующие показатели в аналитике.

Оформление **не переводит реальные деньги**, не организует доставку и не означает физического резервирования товара. Для операции «Купить сейчас» предусмотрена защита от повторного создания одного и того же заказа.

<a id="ru-admin"></a>

### Административная панель

Раздел `/admin` доступен только учётным записям с соответствующими полномочиями. В нём предусмотрены:

- **Товары:** создание и изменение карточек, выбор категорий и редактирование характеристик, управление ценой, активностью, фотографиями и их порядком; поиск, фильтры, сортировка и подтверждение опасных действий.
- **Пользователи:** поиск и просмотр учётных записей, управление статусом и блокировкой; изменение ролей ограничено полномочиями владельца.
- **Отзывы:** административные операции над отзывами и ответами магазина в пределах доступных прав.
- **Аналитика:** сводные показатели заказов, продаж и товаров, графики по периодам и сравнение выбранных позиций. Показатели демонстрационной базы не отражают реальную коммерческую деятельность.
- **Журнал событий:** поиск и фильтрация действий по категории, результату и датам для просмотра истории операций.

Формы редактирования предусматривают подтверждения при удалении и защиту от случайной потери несохранённых изменений там, где она реализована.

<a id="ru-demo"></a>

### Демонстрационная учётная запись

В исходной документации к демонстрационному окружению указана следующая запись:

| Поле | Значение |
|---|---|
| Логин | `testuser12345` |
| Пароль | `testtest1234` |

Её доступность зависит от содержимого восстановленного дампа. Для проверки регистрации можно создать собственную локальную учётную запись. Доступ администратора не предоставляется автоматически каждому новому пользователю.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-arch"></a>

## Архитектура

<a id="ru-services"></a>

### Сервисы и движение запросов

```mermaid
flowchart TB
    CLIENT["Браузер пользователя"] --> NGINX["Nginx: сайт и обратный прокси"]
    NGINX --> STATIC["React и TypeScript: файлы интерфейса"]
    CLIENT --> REQUEST["HTTP-запросы к API магазина"]
    REQUEST --> NGINX
    NGINX --> BACKEND["FastAPI: обработка запросов"]
    BACKEND --> SERVICE["Сервисный слой и бизнес-правила"]
    SERVICE --> ORM["SQLAlchemy 2 и psycopg 3"]
    ORM --> DATABASE["PostgreSQL 18: основные данные"]
    SERVICE --> CACHE["Redis 8: кэш повторных чтений"]
    BACKEND --> MEDIA["backend/media: загруженные изображения"]
    BACKEND --> AI["UXO · BAO"]
    AI --> MODEL["DeepSeek API"]
    AI --> SERVICE
```

**Frontend** отвечает за страницы и взаимодействия; **Nginx** отдаёт собранный сайт и направляет запросы `/api` и `/media` к FastAPI. **Backend** проверяет права доступа, обрабатывает запросы и применяет бизнес-правила. **PostgreSQL** хранит основные данные, **Redis** ускоряет повторные чтения, а загруженные изображения находятся в файловой системе, отдельно от БД.

<a id="ru-compat"></a>

### Проверка конфигурации ПК

```mermaid
flowchart TD
    START["Выбор комплектующих"] --> SAVE["Можно сохранить непустую конфигурацию"]
    START --> FULL["Проверка заполнения восьми позиций"]
    FULL --> MISSING["Если сборка неполная: дополнить выбор"]
    MISSING --> START
    FULL --> CHECK["Если сборка полная: запрос в FastAPI"]
    CHECK --> RULES["Сравнение нормализованных характеристик"]
    RULES --> OK["Совместимо: разрешить добавление в корзину"]
    RULES --> CONFLICT["Несовместимо: показать конфликты"]
    RULES --> UNKNOWN["Данных недостаточно: показать неопределённость"]
    CONFLICT --> START
    UNKNOWN --> START
```

**Почему проверка на сервере:** браузер отвечает за удобный выбор, а окончательное решение должно опираться на единые правила и данные каталога. Это позволяет повторять проверку при действиях с корзиной и не доверять одному лишь состоянию интерфейса.

<a id="ru-api"></a>

### API-контракт и состояние интерфейса

```mermaid
flowchart LR
    UI["Компоненты React"] --> LOCAL["Zustand: локальное состояние"]
    UI --> QUERY["TanStack Query: серверные данные"]
    QUERY --> CLIENT["Orval: сгенерированный API-клиент"]
    CLIENT --> VALIDATION["Zod: проверка ответов"]
    CLIENT --> API["FastAPI: HTTP API и Pydantic"]
    API --> SERVICE["Сервисы и бизнес-правила"]
    SERVICE --> ORM["SQLAlchemy 2"]
    ORM --> DATABASE["PostgreSQL"]
```

FastAPI формирует OpenAPI-спецификацию, Orval создаёт по ней типизированные запросы и React Query hooks, а Zod используется для проверки полученных данных во время выполнения. **Zustand** хранит клиентское состояние — например, текущий выбор в конструкторе. **TanStack Query** занимается загрузкой, обновлением и повторным использованием серверных данных. Генерируемые файлы находятся в `frontend/src/api/generated/` и не редактируются вручную.

<a id="ru-auth"></a>

### Аутентификация и защита данных

Система разделяет публичные страницы магазина и приватные данные пользователя. После входа используется короткоживущий JWT access token в памяти приложения; обновление сессии работает с refresh token в **HttpOnly cookie**, предусмотрены ротация refresh token, CSRF-защита соответствующих операций, отзыв сессий и хеширование паролей через **Argon2**. Доступ к административным маршрутам и приватным данным проверяется **на сервере**, а не только скрытием кнопок в браузере.

<a id="ru-cache"></a>

### Для чего нужен Redis

```mermaid
flowchart TD
    REQUEST["Повторяющийся запрос"] --> LOOKUP["Проверка кэша Redis"]
    LOOKUP --> HIT["Запись найдена: взять готовые данные"]
    LOOKUP --> MISS["Нет записи или Redis недоступен"]
    MISS --> DATABASE["Прочитать данные из PostgreSQL"]
    DATABASE --> STORE["По возможности сохранить ответ с TTL"]
    STORE --> RESPONSE["Вернуть ответ пользователю"]
    HIT --> RESPONSE
    CHANGE["Изменение данных и успешный COMMIT"] --> INVALIDATION["Инвалидация зависимого кэша"]
```

Redis снижает нагрузку на PostgreSQL при повторяющихся запросах. В проекте кэшируются подходящие чтения каталога, фильтров, страниц товаров, характеристик, поисковых подсказок, отзывов, избранного, отдельных показателей профиля, аналитики и справочников. Для курсов валют предусмотрено разделяемое кэшированное состояние. Записи имеют ограниченное время жизни; изменение исходных данных сопровождается механизмами инвалидации после успешной транзакции.

**Redis не является источником истины:** если он недоступен, поддерживаемые операции чтения возвращаются к PostgreSQL. В кэш намеренно не помещаются решения об авторизации, оформление заказа, текущее наличие, критичные цены, проверка совместимости и операции изменения пользовательских данных. Содержимое Redis не сохраняется между перезапусками — этот кэш можно восстановить автоматически.

<a id="ru-transactions"></a>

### Как магазин учитывает цену от каталога до отчёта

**Проследим путь одного SSD.** Сначала покупатель видит его цену в каталоге, затем сохраняет в сборке и оформляет заказ. Через неделю администратор меняет цену и запрашивает отчёт о продажах. На каждом этапе у цены свой источник.

1. [Валюты](backend/app/services/currency_rates.py). Каталог и расчёты опираются на рубли. Курсы Банка России нужны для отображения сумм в USD и EUR.
2. [Сборки](backend/app/services/build_service.py). При сохранении сервер блокирует запись владельца для проверки лимита в пять сборок. В корзине остаётся собственный состав, даже если исходную сборку позже изменили. Для обложки используется фото корпуса, при его отсутствии — `constructor.png`.
3. [Корзина](backend/app/services/cart_service.py). При оформлении сервер блокирует строки корзины, затем товары в порядке идентификаторов. Проверяет переданный состав и сумму, остатки и совместимость сборок. Для быстрой покупки ключ идемпотентности позволяет распознать повтор одного запроса.
4. [Аналитика](backend/app/services/analytics_service.py). Каждой проданной позиции соответствует запись `sales_line_facts` с уникальным `source_order_item_id`. Выручка сохраняет цену на момент продажи. Заказы считаются по уникальным идентификаторам, поэтому восемь деталей в одном заказе не превращаются в восемь заказов. Удаление аккаунта сохраняет историю продаж.

**Что происходит при ошибке записи.** [Сервис галереи](backend/app/services/product_image_service.py) убирает новые файлы при откате и удаляет заменённые оригиналы после успешной фиксации транзакции. [Инвалидация кэша](backend/app/services/cache_invalidation.py) учитывает завершение транзакции. [Журнал событий](backend/app/services/event_service.py) связывает успешные действия с основной операцией и позволяет отдельно записать отказ.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-tech"></a>

## Технологии и инструменты

Названия ведут к документации и первоисточникам. Прямые зависимости и команды указаны в [pyproject.toml](backend/pyproject.toml) и [package.json](frontend/package.json), полные версии зависимостей — в [uv.lock](backend/uv.lock) и [package-lock.json](frontend/package-lock.json).

<a id="ru-stack-ai"></a>

### Оркестрация, модели и потоковые ответы

| Технология | Роль в проекте |
|---|---|
| **[Pydantic AI](https://ai.pydantic.dev/)**, **[AGUIAdapter](https://ai.pydantic.dev/ui/ag-ui/)** | `pydantic-ai[ag-ui]`, типизированные зависимости, регистрация инструментов, передача событий. [Код](https://github.com/pydantic/pydantic-ai). |
| **[DeepSeek API](https://api-docs.deepseek.com/)** | Модель за [серверным адаптером](backend/app/ai/shared/model.py). [DeepSeek](https://github.com/deepseek-ai). |
| **[AG-UI](https://docs.ag-ui.com/)**, **[@ag-ui/client](https://docs.ag-ui.com/sdk/js/client/http-agent)**, **[SSE](https://html.spec.whatwg.org/multipage/server-sent-events.html)** | Формат событий и [клиент UXO](frontend/src/features/ai-chat/aguiAdapter.ts). [Код протокола](https://github.com/ag-ui-protocol/ag-ui). |
| **[@copilotkit/react-core](https://docs.copilotkit.ai/)** | React SDK из зависимостей фронтенда. Компоненты чата реализованы в проекте. [Код SDK](https://github.com/CopilotKit/CopilotKit). |
| **[Pillow](https://pillow.readthedocs.io/en/stable/)** | Проверка формата, нормализация и уменьшение изображений. [Код](https://github.com/python-pillow/Pillow). |
| **[asyncio](https://docs.python.org/3/library/asyncio.html)**, **[Starlette](https://github.com/Kludex/starlette)**, **[AnyIO](https://anyio.readthedocs.io/en/stable/)** | Асинхронный HTTP, выполнение фоновых операций, ожидание и отмена задач. |

<a id="ru-front"></a>

### Клиентская часть

| Технология | Роль в проекте |
|---|---|
| **[React 19](https://react.dev/)**, **[React DOM](https://react.dev/reference/react-dom)**, **[TypeScript 7](https://www.typescriptlang.org/docs/)** | Компоненты, рендеринг и типизация пользовательского интерфейса. |
| **[Vite 8](https://vite.dev/guide/)**, **[@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react)** | Локальный dev-сервер и production-сборка. |
| **[Tailwind CSS 4](https://tailwindcss.com/docs)**, **[@tailwindcss/vite](https://tailwindcss.com/docs/installation/using-vite)**, **[cn](https://www.npmjs.com/package/cn)** | Стили, дизайн-токены и объединение классов. |
| **[React Router 8](https://reactrouter.com/)** | Переходы между страницами и маршруты личного кабинета и админки. |
| **[Zustand 5](https://zustand.docs.pmnd.rs/)** | Состояние клиента, в том числе конструктора и пользовательского интерфейса. |
| **[TanStack Query 5](https://tanstack.com/query/latest/docs/framework/react/overview)** | Получение и актуализация серверных данных, локальный кэш запросов. |
| **[Orval 8](https://orval.dev/)**, **[OpenAPI](https://spec.openapis.org/oas/latest.html)**, **[Zod 4](https://zod.dev/)** | Генерация типизированного API-клиента и проверка данных. |
| **[i18next](https://www.i18next.com/)**, **[react-i18next](https://react.i18next.com/)** | Русская и английская локализация. |
| **[GSAP](https://gsap.com/docs/v3/)**, **[Motion](https://motion.dev/docs/react)** | Анимации и переходы. |
| **[Recharts](https://recharts.github.io/)** | Графики административной аналитики. |
| **[Sonner](https://sonner.emilkowal.ski/)** | Уведомления об успешных действиях и ошибках. |
| **[React Icons](https://react-icons.github.io/react-icons/)** | Иконки интерфейса. |
| **[date-fns](https://date-fns.org/)**, **[react-datepicker](https://github.com/Hacker0x01/react-datepicker)** | Работа с датами и выбор дат. |
| **[@fontsource-variable/inter](https://fontsource.org/fonts/inter)**, **[@fontsource-variable/tektur](https://fontsource.org/fonts/tektur)**, **[@fontsource/russo-one](https://fontsource.org/fonts/russo-one)** | Локально подключённые шрифты. |
| **[react-is](https://www.npmjs.com/package/react-is)** | Вспомогательная React-зависимость. |
| **[@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node)**, **[@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react)**, **[@types/react-dom](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom)** | Типы окружения и интерфейса из [DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped). |

<a id="ru-back"></a>

### Серверная часть и данные

| Технология | Роль в проекте |
|---|---|
| **[Python 3.15](https://docs.python.org/3.15/)**, **[FastAPI](https://fastapi.tiangolo.com/)**, **[Uvicorn](https://github.com/Kludex/uvicorn)** | Язык, веб-API и HTTP-сервер. |
| **[Pydantic 2](https://docs.pydantic.dev/latest/)**, **[Pydantic Settings](https://docs.pydantic.dev/latest/concepts/pydantic_settings/)**, **[email-validator](https://github.com/JoshData/python-email-validator)** | Схемы, проверка данных и конфигурация. |
| **[SQLAlchemy 2](https://docs.sqlalchemy.org/en/20/)**, **[psycopg 3](https://www.psycopg.org/psycopg3/docs/)**, **[PostgreSQL 18](https://www.postgresql.org/docs/18/)** | Модели, транзакции и постоянное хранение данных. |
| **[Alembic](https://alembic.sqlalchemy.org/en/latest/)** | История и применение изменений схемы БД при сопровождении проекта. |
| **[Redis 8](https://redis.io/docs/latest/)**, **[redis-py](https://redis.readthedocs.io/en/stable/)** | Серверное кэширование с контролируемой инвалидацией. |
| **[PyJWT](https://pyjwt.readthedocs.io/en/stable/)**, **[pwdlib](https://github.com/frankie567/pwdlib)**, **[Argon2](https://github.com/P-H-C/phc-winner-argon2)** | Токены, хеширование паролей и безопасность сессий. |
| **[HTTPX](https://www.python-httpx.org/)** | HTTP-запросы к внешнему источнику курсов валют. |
| **[python-multipart](https://github.com/Kludex/python-multipart)** | Приём форм и загружаемых изображений. |
| **[uv](https://docs.astral.sh/uv/)**, **[uv.lock](https://docs.astral.sh/uv/concepts/projects/layout/)** | Установка и фиксация Python-зависимостей. |
| **[Poe the Poet](https://poethepoet.natn.io/)** | Команды локальной разработки и проверок из `pyproject.toml`. |

<a id="ru-qa"></a>

### Развёртывание, тестирование и контроль качества

| Инструмент | Назначение |
|---|---|
| **[Docker](https://docs.docker.com/)**, **[Docker Compose](https://docs.docker.com/compose/)** | Сборка и запуск четырёх связанных контейнеров. |
| **[Nginx](https://nginx.org/en/docs/)** | Раздача готового frontend и обратное проксирование к API. |
| **[Node.js 24](https://nodejs.org/docs/latest-v24.x/api/)**, **[npm](https://docs.npmjs.com/)** | Установка frontend-зависимостей и сборка внутри Docker. |
| **[Vitest 5](https://vitest.dev/guide/)**, **[React Testing Library](https://testing-library.com/docs/react-testing-library/intro/)**, **[jest-dom](https://github.com/testing-library/jest-dom)**, **[user-event](https://testing-library.com/docs/user-event/intro/)**, **[jsdom](https://github.com/jsdom/jsdom)** | Проверки пользовательского интерфейса. |
| **[pytest](https://docs.pytest.org/en/stable/)**, **[pytest-asyncio](https://pytest-asyncio.readthedocs.io/en/stable/)**, **[pytest-cov](https://pytest-cov.readthedocs.io/en/latest/)**, **[HTTPX](https://www.python-httpx.org/)** | Модульные и интеграционные проверки backend. |
| **[Oxlint](https://oxc.rs/docs/guide/usage/linter.html)**, **[Ruff](https://docs.astral.sh/ruff/)**, **[mypy](https://mypy.readthedocs.io/en/stable/)**, **[TypeScript compiler](https://www.typescriptlang.org/docs/handbook/compiler-options.html)** | Линтинг, форматирование и статические проверки. |
| **[Semgrep](https://semgrep.dev/docs/)** | Дополнительные правила статического анализа безопасности в настроенном процессе проверки кода. |
| **[Swagger UI](https://swagger.io/tools/swagger-ui/)** | Интерактивная документация HTTP API. |
| **[Gitleaks](https://github.com/gitleaks/gitleaks#usage)** | Поиск случайно добавленных секретов. [Исходный код и правила](https://github.com/gitleaks/gitleaks). |
| **[esbuild](https://esbuild.github.io/)** | Вспомогательный инструмент сборки, упомянут в разрешениях установки npm. |
| **[Mermaid](https://mermaid.js.org/)** | Диаграммы архитектуры и последовательностей в этом README. |

Gitleaks и [Semgrep](https://github.com/semgrep/semgrep) дополняют локальные проверки при настройке соответствующих хуков. Команды линтеров приложения выполняются отдельно.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-docker"></a>

## Быстрый запуск на своём компьютере

**Для обычного просмотра магазина нужны только Docker Desktop (или Docker Engine с Compose), распакованный архив проекта и файл конфигурации `.env`.** Устанавливать отдельно Python, Node.js, npm, uv, Nginx, PostgreSQL или Redis не нужно.

<a id="ru-docker-how"></a>

### Как работают четыре контейнера

[Compose](compose.yaml) ждёт готовности PostgreSQL и Redis перед запуском API. Когда бэкенд успешно отвечает на `/health/db`, стартует веб-сервер. Оба оркестратора работают внутри `backend`. За генерацию ответов отвечает внешний API DeepSeek.

| Сервис | Порт хоста → контейнер | Сборка и данные |
|---|---|---|
| `db` | `55432 → 5432` | `postgres:18.6`, том `postgres_data`. [Инициализация](database/init-db.sh) восстанавливает снимок на пустом томе. |
| `redis` | `6379 → 6379` | `redis:8-alpine`, 256 МБ, вытеснение `allkeys-lru`, без записи на диск. |
| [`backend`](backend/Dockerfile) | `8000 → 8000` | Python 3.15, `uv sync --frozen --no-dev --no-install-project`, Uvicorn от непривилегированного пользователя. Медиафайлы доступны через каталог хоста. |
| [`frontend`](frontend/Dockerfile) | `80 → 80` | Node.js 24 собирает `dist`. [Nginx](frontend/nginx.conf) отдаёт SPA и проксирует `/api/` и `/media/`. |

<a id="ru-download"></a>

### 1. Получить проект

Скачайте ZIP из [репозитория](https://github.com/Addqd/configurable-pc-store) (**Code → Download ZIP**) и распакуйте его. Убедитесь, что рядом с `compose.yaml` находятся папки `frontend/`, `backend/` и `database/`, включая `database/pc_builder.dump` и `database/init-db.sh`. Откройте PowerShell или терминал **в корне распакованной папки**.

Для версии с помощниками убедитесь, что в `backend/app/ai/` есть `shared/`, `uxo/` и `bao/`.

<a id="ru-env"></a>

### 2. Создать `.env`

В корне, рядом с `compose.yaml`, создайте текстовый файл **`.env`** со следующим содержимым:

```dotenv
POSTGRES_DB=pc_builder
POSTGRES_USER=pc_builder
POSTGRES_PASSWORD=REPLACE_WITH_YOUR_OWN_STRONG_PASSWORD
JWT_SECRET_KEY=REPLACE_WITH_A_RANDOM_PRIVATE_SECRET_OF_AT_LEAST_32_CHARACTERS
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
```

Замените оба значения-заглушки **собственными** секретами; `JWT_SECRET_KEY` должен содержать не менее 32 символов. Файл `.env` не публикуется в Git и не должен передаваться посторонним. Остальные настройки подключения внутри Docker уже заданы в `compose.yaml` (`db:5432` и `redis:6379`). Для локального HTTP применяется режим `APP_ENV=development` с `COOKIE_SECURE=false`.

**Это обязательный подготовительный шаг:** текущий Compose не генерирует секреты автоматически, поэтому сценарий установки состоит из настройки `.env` и **одной команды запуска**.

<a id="ru-keys"></a>

#### Подключение PC Builder AI

Для работы с витриной и конструктором ключ модели не требуется. Чтобы получать ответы в обоих чатах, укажите свой ключ в `DEEPSEEK_API_KEY`. Запросы к провайдеру могут быть платными. Ключ передаётся только в `backend`. Не добавляйте его в `VITE_*`, клиентскую сборку или скриншоты.

**Если у вас более ранняя копия проекта**, проверьте, что в `services.backend.environment` файла `compose.yaml` есть обе строки ниже. Одного объявления переменных в корневом `.env` недостаточно для передачи в контейнер.

```yaml
DEEPSEEK_API_KEY: "${DEEPSEEK_API_KEY:-}"
DEEPSEEK_MODEL: "${DEEPSEEK_MODEL:-deepseek-flash}"
```

В конфигурации для чата у Nginx есть отдельные правила для `/api/v1/ai/chat` и `/api/v1/admin/ai/chat`. В обоих отключена буферизация запроса и ответа, `proxy_read_timeout` равен `330s`. Размер тела учитывает одно фото для UXO и до двух для BAO плюс данные формы. Если текст приходит целиком в конце или прокси возвращает `413` при вложении допустимого размера, проверьте правила конкретного маршрута в `frontend/nginx.conf`.

<a id="ru-up"></a>

### 3. Запустить весь магазин

Убедитесь, что Docker Desktop запущен, затем из корня проекта выполните:

```powershell
docker compose up -d --build
```

Docker самостоятельно соберёт Frontend и Backend, запустит **PostgreSQL, Redis, Backend и Frontend (Nginx)**, проверит готовность зависимостей и поднимет сайт. При первой инициализации **пустого** тома PostgreSQL скрипт `database/init-db.sh` восстановит структуру и демонстрационные записи из `database/pc_builder.dump`. Для этой поставки отдельно запускать Alembic, `uv run poe dev` или `npm run dev` **не требуется**.

| Адрес | Назначение |
|---|---|
| **http://localhost** | Магазин (порт 80). |
| **http://localhost:8000/docs** | Swagger UI — документация API. |
| **http://localhost:8000/health/db** | Проверка подключения backend к PostgreSQL. |

Порты `80`, `8000`, `55432` и `6379` должны быть свободны. В поставке они привязаны к `127.0.0.1`, то есть рассчитаны на доступ **с того же компьютера**, а не из интернета.

<a id="ru-down"></a>

### 4. Проверить и остановить

```powershell
docker compose ps
docker compose logs --tail=100 backend
```

В нормальном состоянии контейнеры `db` и `backend` проходят healthcheck, `redis` готов к работе, а `frontend` запущен. Для остановки и удаления контейнеров **без удаления базы**:

```powershell
docker compose down
```

Чтобы запустить магазин снова, достаточно `docker compose up -d`. **Не используйте `docker compose down -v`**, если хотите сохранить данные: флаг `-v` удаляет именованный том `postgres_data`.

<a id="ru-data"></a>

### Важные особенности демонстрационных данных

- **База восстанавливается один раз.** `pg_restore` срабатывает только при инициализации нового пустого тома PostgreSQL. Повторный запуск Compose или пересборка образов **не перезаписывают** уже существующие записи. Дамп содержит данные на момент создания снимка, а не изменения, сделанные после него.
- **Фотографии отдельно от дампа.** Загруженные администратором файлы находятся в `backend/media/`, который исключён из Git. В ZIP из GitHub этих файлов может не быть. Строки о фотографиях сохраняются в БД, но для отображения всех исходных изображений необходимо отдельно предоставить соответствующие файлы в `backend/media/`. Встроенные в frontend изображения и предусмотренные заглушки не заменяют отсутствующие оригиналы.
- **Медиа сохраняются на хосте.** Папка `./backend/media` подключена к backend-контейнеру как bind mount. При работе через Linux необходимо обеспечить непривилегированному пользователю backend права на запись в эту папку.
- **Кэш временный.** Redis не хранит данные на диске; после перезапуска он постепенно заполняется заново.
- **Обновление схемы — отдельная задача.** Восстановление дампа на пустом томе не означает автоматическое применение будущих миграций к уже существующей базе.
- **Простая проверка после установки:** откройте главную, каталог и карточку товара; войдите в демонстрационный аккаунт или зарегистрируйте новый и проверьте конструктор и корзину. Полнота галерей зависит от наличия файлов `backend/media`.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-dev"></a>

## Разработка и проверки

Docker — основной способ **демонстрационного запуска**. Для работы непосредственно над исходным кодом предусмотрены отдельные команды.

Для разработки установите Python 3.15, uv, Node.js 24 и npm. Если нужен только слой данных, выполните `docker compose up -d db redis` из корня. Проверьте, что локальная конфигурация API указывает на опубликованные порты PostgreSQL и Redis. Запускайте backend и frontend в разных терминалах из корня проекта.

| Область | Команды | Что делают |
|---|---|---|
| Backend | `cd backend` → `uv sync` → `uv run poe dev` | Устанавливают зависимости и запускают FastAPI с автообновлением. |
| Backend | `uv run poe check` | Ruff lint → проверка форматирования → mypy → pytest. |
| Backend | `uv run poe test`, `uv run poe coverage` | Тесты и отчёт о покрытии. |
| Frontend | `cd frontend` → `npm ci` → `npm run dev` | Устанавливают зависимости и запускают Vite. |
| Frontend | `npm run lint`, `npm run test:run`, `npm run build` | Линтинг, тесты и production-сборка. |
| API | `npm run api:generate` из `frontend/` | Обновляет клиент Orval по запущенному OpenAPI endpoint. |
| Backend | `uv run poe lint`, `uv run poe format-check`, `uv run poe typecheck` | По отдельности проверяют стиль, формат и типы без изменения файлов. |

Обычный dev-сервер frontend работает на `http://localhost:5173`, backend — на `http://127.0.0.1:8000`. При локальном запуске вне Docker backend использует настройки БД из `.env`; это **другой** способ работы, не обязательный для посетителя портфолио. При одновременном запуске dev- и Docker-серверов учитывайте конфликты портов.

Для интеграционных тестов, меняющих данные, требуется **изолированная тестовая PostgreSQL-база** и `PC_BUILDER_TEST_DATABASE_URL`. Не направляйте такие тесты на демонстрационную или рабочую БД: проект проверяет имя тестовой базы и не должен изменять основное хранилище тестовыми сценариями.

<a id="ru-verify"></a>

### Как проверить помощников

- **UXO.** Откройте каталог и попросите сравнить цены двух известных моделей. Сверьте разницу с карточками. В конструкторе попросите заменить одну деталь, проверьте сумму, примените предложение и отмените его. Проверьте, что остальные слоты сохранились.
- **BAO.** Войдите под учётной записью с правами панели. Запросите продажи за конкретный период, откройте отчёт из чата и сверьте фильтры. Попросите подготовить правку товара, затем отклоните её и убедитесь, что запись не изменилась.

**Автотесты по сценариям** · [повторное применение](backend/tests/ai/test_proposal_idempotency.py) · [каталог и фото](backend/tests/ai/test_catalog_batch_visual_search.py) · [резерв для BAO](backend/tests/ai/test_bao_capacity_reservation.py) · [завершение запуска](backend/tests/ai/bao/test_bao_run_lifecycle.py) · [владение вложениями](backend/tests/ai/bao/test_attachment_ownership_lifecycle.py) · [клиент админки](frontend/src/features/ai-chat/bao/adminApi.test.ts).

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

<a id="ru-tree"></a>

## Структура репозитория

```text
configurable-pc-store/
├── backend/
│   ├── app/
│   │   ├── ai/
│   │   │   ├── shared/       # Модель, нагрузка, изображения и события
│   │   │   ├── uxo/          # Витрина, prompts/ и skills/
│   │   │   └── bao/          # Админка, prompts/ и skills/
│   │   ├── api/              # HTTP-маршруты
│   │   ├── core/             # Конфигурация, сессии, кэш
│   │   ├── db/               # Подключение к PostgreSQL
│   │   ├── models/           # SQLAlchemy-модели
│   │   ├── schemas/          # Pydantic-схемы
│   │   └── services/         # Бизнес-логика
│   ├── alembic/              # Миграции БД
│   ├── media/                # Загружаемые файлы (не входят в Git)
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── uv.lock
├── frontend/
│   ├── src/
│   │   ├── api/generated/    # Orval-клиент
│   │   ├── components/       # Компоненты интерфейса
│   │   ├── features/ai-chat/ # UXO, bao/, shared/
│   │   ├── i18n/             # Переводы
│   │   ├── pages/            # Страницы магазина и админки
│   │   ├── router/           # Маршруты
│   │   └── stores/           # Zustand
│   ├── Dockerfile
│   ├── nginx.conf
│   └── package.json
├── database/
│   ├── init-db.sh            # Автовосстановление на пустом томе
│   └── pc_builder.dump       # Демонстрационный снимок БД
├── docs/                     # Технические и дизайн-материалы
├── scripts/                  # Вспомогательные инструменты
├── compose.yaml              # Все четыре сервиса
├── .dockerignore             # Исключения для Docker-сборки
└── README.md
```

<a id="ru-scope"></a>

## Границы поставки и развёртывание

**Проект полностью реализован в рамках локальной демонстрации.** UXO сравнивает товары в диалоге. Отдельная страница сравнения и публичный маркетплейс сборок в поставку не входят. Платежи, доставка и реальное складское движение не выполняются. Заказы и аналитические данные учебные. При подключении DeepSeek запросы к модели реальны.

При необходимости приложение **можно адаптировать для VPS**, однако текущая конфигурация Compose предназначена для локального компьютера. Публичный сервер, домен, HTTPS, управление production-секретами, резервное копирование, мониторинг и защита сетевого периметра в неё не включены. Нельзя считать локальные настройки cookies и открываемых портов готовой конфигурацией для интернета.

<a id="ru-rights"></a>

## Авторство и права

**Автор и правообладатель оригинального кода, архитектуры и документации: [Addqd](https://github.com/Addqd).**

**© 2026 Addqd. All rights reserved. / Все права защищены.**

Публикация исходного кода служит целям демонстрации портфолио. Разрешены ознакомление с проектом и его локальный запуск для оценки; отдельная открытая лицензия на распространение, модификацию для сторонних продуктов или коммерческое использование не предоставляется. Для получения дополнительных разрешений обратитесь к автору. Сторонние бренды и материалы остаются собственностью соответствующих правообладателей.

[↑ Оглавление раздела](#ru-index) · [К началу](#top) · [English](#en-index)

---

<a id="english"></a>

# English

<a id="en-index"></a>

**English contents** · [Русский](#ru-index) · [Main index](#top)

- **[Overview](#en-about)** — [Purpose](#en-legal) · [Scope](#en-scope) · [Rights](#en-rights)
- **[PC Builder AI](#en-ai)** — [Concurrency](#en-shared) · [Images](#en-photos)
- **[UXO · Shopper](#en-uxo)** — [Design](#en-uxo-how) · [Examples](#en-uxo-use) · [Apply](#en-uxo-apply) · [Skills and code](#en-uxo-skills)
- **[BAO · Administrator](#en-bao)** — [Design](#en-bao-how) · [Examples](#en-bao-use) · [Apply and undo](#en-bao-apply) · [Skills and code](#en-bao-skills)
- **[Store](#en-store)** — [Builder](#en-builder) · [Checkout](#en-checkout) · [Admin panel](#en-admin) · [Demo account](#en-demo)
- **[Architecture](#en-arch)** — [Services](#en-services) · [Compatibility](#en-compat) · [API](#en-api) · [Sessions](#en-auth) · [Redis](#en-cache) · [Transactions](#en-transactions)
- **[Technology](#en-tech)** — [AI](#en-stack-ai) · [Frontend](#en-front) · [Backend](#en-back) · [Tooling and QA](#en-qa)
- **[Docker Compose](#en-docker)** — [Containers](#en-docker-how) · [Download](#en-download) · [Setup](#en-env) · [DeepSeek](#en-keys) · [Start](#en-up) · [Stop](#en-down) · [Data](#en-data)
- **[Development](#en-dev)** — [Chat checks](#en-verify) · [Repository layout](#en-tree)

<a id="en-about"></a>

## About the project

**PC Builder & Store is a complete portfolio project for a store selling PC components and prebuilt computers. Its flagship feature is PC Builder AI, a pair of orchestrators serving both sides of the storefront.**

**UXO** helps shoppers choose parts, compare prices and check compatibility. They decide what to transfer to the builder, save to their profile or order in a demo checkout. **BAO** connects store search, reports and catalog editing. Staff can go from “Which products are selling slowly?” to reviewing a specific listing change before committing it.

Both assistants use the store’s services. Follow a question into a catalog query, see how the server validates results and identify which user actions write to PostgreSQL. The [local distribution](#en-docker) runs with Docker Compose. Public VPS deployment is outside its scope.

<a id="en-legal"></a>

## Purpose and legal notice

> **PC Builder & Store is a non-commercial educational portfolio project created solely to demonstrate software design and engineering skills.** It is not an operating retailer, does not conduct actual sales, does not process real payments, and generates no revenue. Customer profiles, orders, sales figures, reviews, and other activity contained in the demonstration database are fictional; any resemblance to real individuals or events is coincidental. References to manufacturers, trademarks, and product models are included strictly to illustrate interface and technical use cases, without commercial use or any claim of affiliation, endorsement, or partnership. Third-party trademarks and materials remain the property of their respective owners.
>
> **AI-assisted development:** artificial intelligence tools were used as supporting development aids. Project requirements, architecture, and key technical decisions were determined by a human.
>
> **Author and rights holder of the project's original materials: [Addqd](https://github.com/Addqd). All rights reserved.** The source code is publicly accessible for portfolio review and local evaluation, not under an open license allowing redistribution or commercial use.

<a id="en-ai"></a>

## PC Builder AI · two orchestrators

**What does “change this SSD” mean?** In the storefront, the assistant can propose a replacement in the current build and show the new total. In the admin panel, a staff member can change the price of that same SSD in the catalog. Each operation has its own target, permissions and confirmation step.

| | [UXO · storefront](#en-uxo) | [BAO · admin](#en-bao) |
|---|---|---|
| Who uses it | A guest or signed-in shopper | An administrator or owner with a valid session |
| Context | Question, page, builder selections, accessible catalog data and the shopper’s own builds | Current workspace, verified record references, filters and permitted metrics |
| Specialists | Catalog · Builder · Value | Search · Analysis · Editor |
| What a click does | Applies a validated selection to the local draft | Opens a filtered view or confirms a specific server-side change |
| Response stream | `POST /api/v1/ai/chat` → `uxo_result` | `POST /api/v1/admin/ai/chat` → `bao_result` |

Both assistants run inside the same FastAPI application. Each has a conversational orchestrator and three specialists. The orchestrator selects the tools a request needs. A question like “What kind of store is this?” can be answered directly.

**How to read the code.** The application loads role instructions from `prompts/`. In `skills/`, each `SKILL.md` describes a capability, its inputs, constraints and entry point. Python implements the behavior. The model can call only registered tools. For example, `compare_products` exposes a comparison while `compare_verified_prices` performs the arithmetic. Internal handlers are called by application code.

<a id="en-uxo"></a>

## UXO · shopping assistant

> **“Build a gaming PC for 1440p under ₽170,000. Keep my case. Fit in a 2 TB SSD if possible.”**

Start with a case in the builder. Say what must stay, set a total budget and identify preferences you can relax. Review the proposed build, compatibility evidence and total. If just one part needs work, refine it in the same conversation.

```mermaid
flowchart TD
    U["Shopper · question, draft, photo"] --> O["UXO · intent and constraints"]
    O --> P["Store profile"]
    O --> C["Catalog · products and stock"]
    O --> B["Builder · selections and compatibility"]
    O --> V["Value · prices and budget"]
    C --> R["Verified results"]
    B --> R
    V --> R
    P --> A["UXO response in chat"]
    R --> A
    A -->|Proposal| D["Review selections and price difference"]
    D -->|Apply| K["Server revalidates the proposal"]
    K -->|Validated| F["Builder draft"]
    K -->|Conflict| X["Clarify or refresh the proposal"]
```

<a id="en-uxo-how"></a>

### How UXO builds a response

1. **Parse constraints.** The [requirements parser](backend/app/ai/uxo/requirements.py) separates constraints from preferences and normalizes money to RUB, storage to GB and noise to dBA. [Routing](backend/app/ai/uxo/routing.py) distinguishes “under ₽20,000” from “is this worth the premium?” The first asks for a filter, the second for a value judgment.
2. **Resolve products.** Catalog resolves names and references to earlier results, then checks specifications and availability. The batch tool `get_products_by_ids` can fetch cards for known items in a build in one tool call.
3. **Build and validate.** Builder works with eight slots. For a full build, retained parts count towards the total. For one replacement, the budget can apply to that slot alone. The [selection algorithm](backend/app/ai/uxo/skills/builder/pc_configuration/handler.py) uses catalog candidates. The [compatibility service](backend/app/services/compatibility.py) returns the verdict.
4. **Calculate the difference.** With verified products and an arithmetic question, [Value](backend/app/ai/uxo/value_execution.py) can compute the result without an extra model call. The orchestrator can delegate to the Value specialist when the shopper wants an explanation of the trade-offs between capacity, price and workload.

[Store profile](backend/app/ai/uxo/prompts/store_profile.md) · [UXO instructions](backend/app/ai/uxo/prompts/orchestrator.md) · [Orchestrator](backend/app/ai/uxo/orchestrator.py) · [Specialist tools](backend/app/ai/uxo/agents.py) · [Result types](backend/app/ai/uxo/schemas.py)

<a id="en-uxo-use"></a>

### Shopper walkthroughs

| Try asking | What to check |
|---|---|
| “Find a quiet cooler for my CPU under ₽6,000.” | Check product cards, current prices and documented specs. Ask which models have a published noise rating if data is missing. |
| “Compare these SSDs. How much more is the second one?” | Check the difference in RUB. Follow up with “What do I get for the extra money?” for a qualitative assessment. |
| “Find this case or a similar one.” Attach a photo. | The assistant reads markings and visual cues, then looks for products in the store. Compare candidates when the exact revision is uncertain. |
| “Replace only the drive with a 2 TB model.” | Review the old and new drives, untouched slots and total. Selecting the installed model again requires no change. |
| “Review my saved build and suggest an upgrade.” | Sign in, identify one of your saved builds and compare the proposal with the original before applying it. |

<a id="en-uxo-apply"></a>

### What happens when you click Apply

```mermaid
sequenceDiagram
    participant U as Shopper
    participant C as Chat and builder
    participant S as FastAPI
    U->>C: Apply proposal
    C->>S: POST /api/v1/ai/proposals/validate
    S-->>C: Verified selections, price and state
    alt Replacement requires confirmation
        C-->>U: Show affected slots
        U->>C: Confirm or cancel
    end
    opt Confirmed change updated the draft
        C->>S: POST /api/v1/ai/proposals/applied
        S-->>C: State acknowledgement
    end
```

The server looks up a [registered proposal](backend/app/ai/uxo/proposals.py) by opaque ID, checks the owner and reads the permitted effects from the stored record. The [client](frontend/src/features/ai-chat/applyProposal.ts) reconciles the current draft with the proposal and distinguishes a repeated click, a restoration and a conflict. A failed acknowledgement leaves the local change intact.

**Saving a build, adding it to the cart and checking out are separate actions.** The client retains up to five pre-change snapshots in the current session for [undo](frontend/src/features/ai-chat/undoProposal.ts). Restoring an earlier selection requires a matching draft.

<a id="en-uxo-skills"></a>

### UXO skills and source examples

**Assembling the team.** The three specialists and orchestrator share one model object. Each request gets its own `UXODeps` context.

[`uxo/orchestrator.py`](backend/app/ai/uxo/orchestrator.py)

```python
def create_agent_suite(model: Model) -> AgentSuite:
    """Build all four agents around one shared model instance."""
    catalog = build_catalog_agent(model)
    builder = build_builder_agent(model)
    value = build_value_agent(model)
    orchestrator = build_orchestrator(model, catalog, builder, value)
    return AgentSuite(
        orchestrator=orchestrator, catalog=catalog, builder=builder, value=value
    )
```

**Two levels of validation.** The `check_build_selection` handler passes selected IDs to the same service as the manual builder. It then records missing slots separately. Confirming that a drive fits leaves the rest of the system to be checked.

[`uxo/skills/builder/compatibility_analysis/handler.py`](backend/app/ai/uxo/skills/builder/compatibility_analysis/handler.py)

```python
result = compatibility_service.check_selections(deps.db, clean)
report = map_compatibility_result(result)
```

**How much more?** The `compare_verified_prices` handler deduplicates by ID and sorts the results. It uses the lower price as the baseline. For example, verified prices of ₽12,000 and ₽15,000 give a difference of **₽3,000, or 25%**. A zero baseline leaves the percentage undefined. These figures illustrate the calculation.

[`uxo/skills/value/price_comparison/SKILL.md`](backend/app/ai/uxo/skills/value/price_comparison/SKILL.md)

```yaml
name: price-comparison
owner: value
script: handler.py
entrypoint: compare_verified_prices
visibility: model_tool
```

The `compare_products` wrapper passes verified product references to the handler. Its `PriceComparison` result includes sorted prices and the spread in rubles and percent.

[`uxo/skills/value/price_comparison/handler.py`](backend/app/ai/uxo/skills/value/price_comparison/handler.py)

```python
cheapest = entries[0]
priciest = entries[-1]
spread = (priciest.price_rub - cheapest.price_rub).quantize(Decimal("0.01"))
percent: Decimal | None = None
if cheapest.price_rub > 0:
    percent = (spread / cheapest.price_rub * Decimal(100)).quantize(Decimal("0.01"))
```

<details>
<summary><strong>All 22 skills · UXO · SKILL.md → Python</strong></summary>

Visibility follows the skill file. `model_tool` denotes a model tool and `internal_only` an application-internal call. Registration determines availability during a run.

| Role | Skill definition | Entry point per SKILL.md | Visibility |
|---|---|---|---|
| Orchestrator | [agent-coordination](backend/app/ai/uxo/skills/orchestrator/agent_coordination/SKILL.md) | [`execute_plan`](backend/app/ai/uxo/skills/orchestrator/agent_coordination/handler.py) | `internal_only` |
| Orchestrator | [conversation-management](backend/app/ai/uxo/skills/orchestrator/conversation_management/SKILL.md) | [`prepare_context`](backend/app/ai/uxo/skills/orchestrator/conversation_management/handler.py) | `internal_only` |
| Orchestrator | [intent-routing](backend/app/ai/uxo/skills/orchestrator/intent_routing/SKILL.md) | [`classify_intent`](backend/app/ai/uxo/skills/orchestrator/intent_routing/handler.py) | `internal_only` |
| Orchestrator | [response-composition](backend/app/ai/uxo/skills/orchestrator/response_composition/SKILL.md) | [`compose_response`](backend/app/ai/uxo/skills/orchestrator/response_composition/handler.py) | `internal_only` |
| Orchestrator | [store-consultation](backend/app/ai/uxo/skills/orchestrator/store_consultation/SKILL.md) | [`get_store_info`](backend/app/ai/uxo/skills/orchestrator/store_consultation/handler.py) | `model_tool` |
| Catalog | [product-filtering](backend/app/ai/uxo/skills/catalog/product_filtering/SKILL.md) | [`filter_candidates`](backend/app/ai/uxo/skills/catalog/product_filtering/handler.py) | `internal_only` |
| Catalog | [product-identification](backend/app/ai/uxo/skills/catalog/product_identification/SKILL.md) | [`resolve_product_identity`](backend/app/ai/uxo/skills/catalog/product_identification/handler.py) | `model_tool` |
| Catalog | [product-recommendation](backend/app/ai/uxo/skills/catalog/product_recommendation/SKILL.md) | [`rank_candidates`](backend/app/ai/uxo/skills/catalog/product_recommendation/handler.py) | `internal_only` |
| Catalog | [product-search](backend/app/ai/uxo/skills/catalog/product_search/SKILL.md) | [`search_catalog`](backend/app/ai/uxo/skills/catalog/product_search/handler.py) | `model_tool` |
| Catalog | [specification-analysis](backend/app/ai/uxo/skills/catalog/specification_analysis/SKILL.md) | [`extract_verified_specs`](backend/app/ai/uxo/skills/catalog/specification_analysis/handler.py) | `model_tool` |
| Catalog | [visual-product-search](backend/app/ai/uxo/skills/catalog/visual_product_search/SKILL.md) | [`search_products_by_image`](backend/app/ai/uxo/skills/catalog/visual_product_search/handler.py) | `model_tool` |
| Builder | [build-diff](backend/app/ai/uxo/skills/builder/build_diff/SKILL.md) | [`diff_builds`](backend/app/ai/uxo/skills/builder/build_diff/handler.py) | `internal_only` |
| Builder | [build-review](backend/app/ai/uxo/skills/builder/build_review/SKILL.md) | [`review_build`](backend/app/ai/uxo/skills/builder/build_review/handler.py) | `model_tool` |
| Builder | [build-rollback](backend/app/ai/uxo/skills/builder/build_rollback/SKILL.md) | [`reverse_change_set`](backend/app/ai/uxo/skills/builder/build_rollback/handler.py) | `model_tool` |
| Builder | [build-upgrade](backend/app/ai/uxo/skills/builder/build_upgrade/SKILL.md) | [`propose_upgrades`](backend/app/ai/uxo/skills/builder/build_upgrade/handler.py) | `model_tool` |
| Builder | [compatibility-analysis](backend/app/ai/uxo/skills/builder/compatibility_analysis/SKILL.md) | [`check_build_selection`](backend/app/ai/uxo/skills/builder/compatibility_analysis/handler.py) | `model_tool` |
| Builder | [pc-configuration](backend/app/ai/uxo/skills/builder/pc_configuration/SKILL.md) | [`construct_build`](backend/app/ai/uxo/skills/builder/pc_configuration/handler.py) | `internal_only` |
| Value | [budget-optimization](backend/app/ai/uxo/skills/value/budget_optimization/SKILL.md) | [`optimize_within_budget`](backend/app/ai/uxo/skills/value/budget_optimization/handler.py) | `model_tool` |
| Value | [price-comparison](backend/app/ai/uxo/skills/value/price_comparison/SKILL.md) | [`compare_verified_prices`](backend/app/ai/uxo/skills/value/price_comparison/handler.py) | `model_tool` |
| Value | [price-performance](backend/app/ai/uxo/skills/value/price_performance/SKILL.md) | [`assess_value`](backend/app/ai/uxo/skills/value/price_performance/handler.py) | `model_tool` |
| Value | [tradeoff-explanation](backend/app/ai/uxo/skills/value/tradeoff_explanation/SKILL.md) | [`summarize_tradeoffs`](backend/app/ai/uxo/skills/value/tradeoff_explanation/handler.py) | `internal_only` |
| Value | [upgrade-evaluation](backend/app/ai/uxo/skills/value/upgrade_evaluation/SKILL.md) | [`evaluate_upgrade`](backend/app/ai/uxo/skills/value/upgrade_evaluation/handler.py) | `model_tool` |

</details>

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-bao"></a>

## BAO · admin assistant

> **“Find SSDs with fewer than five units left. How did they sell last month? Open the chart for the selected models.”**

Open `/admin` as an administrator or owner. Narrow the selection, check the products and request a metric for a specific date range. Open the corresponding view with the same filters. A price or listing edit starts with a separate proposal you can inspect before committing it.

```mermaid
flowchart TD
    U["Staff member in the admin panel"] --> R["FastAPI · session and permissions"]
    R --> O["BAO"]
    O --> S["Search · records and references"]
    O --> A["Analysis · metrics and periods"]
    O --> E["Editor · field validation"]
    S --> T["Answer and filtered navigation"]
    A --> T
    E --> P["Proposal · before and after"]
    P -->|Discard| D["Close without writing"]
    P -->|Apply| X["Permissions, revision and current state"]
    X -->|Success| W["Store service and transaction"]
    X -->|Conflict| C["Refresh data"]
    W --> I["Refresh affected views"]
```

<a id="en-bao-how"></a>

### How BAO connects search, analysis and editing

1. **The session determines permissions.** The [admin router](backend/app/api/admin/__init__.py) checks access. The [authorization layer](backend/app/ai/bao/authorization.py) distinguishes catalog, review, user, event and analytics permissions. Typing a role into chat cannot grant it.
2. **Search records the selection.** A SKU, name or photo lookup returns data and `Ref` handles. The [reference registry](backend/app/ai/bao/references.py) scopes them to the administrator and limits their lifetime. The next step can reuse that exact selection. For account lookup, the server replaces recognized contact details with a reference before calling the model.
3. **Analysis scopes the comparison.** A metric and period define the question for the store or selected products. Handlers return data, applied filters and limitations. The `prepare_admin_navigation` tool targets an allowed view. The [client](frontend/src/features/ai-chat/bao/adminNavigation.ts) validates the parameters and builds the route itself.
4. **Editor prepares a change set.** It requests editing context, validates fields against the [schemas](backend/app/ai/bao/schemas.py) and captures the before and after values. Omitted fields stay untouched. Clearing a value is explicit. The [BAO executor](backend/app/ai/bao/execution.py) handles the write after a staff action.

[Admin profile](backend/app/ai/bao/prompts/admin_profile.md) · [BAO instructions](backend/app/ai/bao/prompts/orchestrator.md) · [Navigation rules](backend/app/ai/bao/prompts/ui_actions.md) · [Orchestrator](backend/app/ai/bao/orchestrator.py) · [Tool registration](backend/app/ai/bao/agents.py)

<a id="en-bao-use"></a>

### Administrator walkthroughs

| Task | Request | Result |
|---|---|---|
| Product | “Find SKU …” | A product card and a way to open the filtered list. Use an actual SKU from the catalog. |
| Photo and statistics | “Which case is in this photo? Show its sales for November 2026.” | Identify candidates first. If several models match, select one before opening its chart. |
| Catalog quality | “Which graphics cards lack photos or descriptions?” | A set of listings to inspect. Narrow it by missing field if needed. |
| Sales | “Compare revenue in September and October 2026.” | Totals, difference, percentage when the baseline is nonzero and comparison limits. Choose dates covered by the demo data. |
| Reviews | “Show unanswered reviews. Draft a store reply to the first one.” | Open filtered reviews and inspect the proposed reply. Confirm it before publication. |
| Users and events | “Find the user with login …” or “Show failed actions this week.” | A short answer and a button to open the record or event log. Looking up an account gives the tool no role-editing powers. |
| New listing | “Create an SSD listing. Which details are missing?” | A request for missing fields, then a proposal. Attach your own files and explicitly request publication to include photos. |
| Bulk edit | “Reduce the price of the selected models by 5%.” | Up to 50 products in a fixed selection per operation. Review the list and new prices before confirming. |

For a single product, `ProductDelta` supports fields including name, SKU, slug, type, manufacturer, price, stock, visibility, description, color and specifications. A [bulk operation](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/handler.py) targets one of `price`, `stock_quantity`, `on_sale` and `is_active`. A percentage discount applies to price.

<a id="en-bao-apply"></a>

### Confirmation, undo and retries

The following routes use `POST` under `/api/v1/admin/ai/proposals`. The [API handlers](backend/app/api/admin/ai.py) and [admin client](frontend/src/features/ai-chat/bao/adminApi.ts) separate state lookup from actions.

| Route | Purpose |
|---|---|
| `/state` | Reconcile proposals with current records. |
| `/{proposal_id}/apply` | Apply verified target values. Retrying the same action with the same `transition_id` returns its recorded result. |
| `/{proposal_id}/undo` | Check current values and perform a supported inverse operation. |
| `/{proposal_id}/discard` | Discard an unapplied proposal and release its attachments. |

```mermaid
sequenceDiagram
    participant A as Administrator
    participant C as BAO chat
    participant P as Proposal API
    participant S as Store service
    A->>C: Prepare a price change
    C-->>A: Show product and both prices
    alt Discard
        C->>P: discard
        P-->>C: Proposal closed
    else Apply
        C->>P: apply + transition_id
        P->>S: Check permissions and current state
        alt Data changed
            S-->>P: Conflict
            P-->>C: Refresh proposal
        else Change allowed
            S-->>P: Write result
            P-->>C: State and invalidated list
            C-->>A: Refreshed data
        end
    end
```

**A conflicting edit.** Another staff member changes a price while the discount proposal is open. The server checks the proposal revision and current data. On conflict, refresh the selection and inspect the affected items. A bulk edit can have a partial result. After a successful write, [the client refreshes affected queries](frontend/src/features/ai-chat/bao/adminCacheInvalidation.ts) using the `invalidated` list.

**What Undo means.** Undoing product creation deactivates the new listing. Undoing creation of an administrative review hides it. Restoring a removed photo requires its recovery copy. The server determines whether the operation is still available.

<a id="en-bao-skills"></a>

### BAO skills and source examples

**The orchestrator’s interface.** BAO registers three delegations and one navigation tool. A specialist’s result carries data, evidence, references, filters and warnings. The UI uses these structured fields to build actions.

[`bao/orchestrator.py`](backend/app/ai/bao/orchestrator.py)

```python
agent.tool(delegate_to_search)
agent.tool(delegate_to_analysis)
agent.tool(delegate_to_editor)
agent.tool(prepare_admin_navigation)
return agent
```

**An undefined percentage.** If revenue rises from zero to ₽50,000, the absolute increase is known. A percentage relative to zero is undefined. The `compare_sales_periods` skill reports that distinction explicitly.

[`bao/skills/analysis/compare_sales_periods/SKILL.md`](backend/app/ai/bao/skills/analysis/compare_sales_periods/SKILL.md)

```yaml
name: compare-sales-periods
owner: analysis
script: handler.py
entrypoint: compare_sales_periods
visibility: model_tool
```

Use the same products and metric for both periods. For periods of different lengths, `PeriodComparison` also supports comparing daily averages.

[`bao/skills/analysis/compare_sales_periods/handler.py`](backend/app/ai/bao/skills/analysis/compare_sales_periods/handler.py)

```python
change = current_value - base_value
percent: Decimal | None = None
note = ""
if base_value == 0:
    note = "baseline is zero; the percentage change is undefined"
    limitations.append("percentage_change_undefined_zero_baseline")
else:
    percent = (change / base_value * 100).quantize(Decimal("0.01"))
```

**Moderation boundary.** A shopper’s name, rating and review text are protected. Staff can prepare a store reply and change publication status or display date. Reviews created by staff have separate editing rules.

[`bao/skills/editor/prepare_review_change/handler.py`](backend/app/ai/bao/skills/editor/prepare_review_change/handler.py)

```python
if review_row.source != "admin":
    forbidden = sorted(provided & CUSTOMER_CONTENT_FIELDS)
    if forbidden:
        return ToolResult[EditResult](
            status="forbidden",
            warnings=["customer_review_content_is_read_only"],
            applied_filters={"forbidden_fields": forbidden},
            data=EditResult(summary="Customer review content cannot be edited"),
        )
```

<details>
<summary><strong>All 22 skills · BAO · SKILL.md → Python</strong></summary>

Visibility follows the skill file. `model_tool` denotes a model tool and `internal_only` an application-internal call. Registration determines availability during a run.

| Role | Skill definition | Entry point per SKILL.md | Visibility |
|---|---|---|---|
| Orchestrator | [delegate-to-analysis](backend/app/ai/bao/skills/orchestrator/delegate_to_analysis/SKILL.md) | [`delegate_to_analysis`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [delegate-to-editor](backend/app/ai/bao/skills/orchestrator/delegate_to_editor/SKILL.md) | [`delegate_to_editor`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [delegate-to-search](backend/app/ai/bao/skills/orchestrator/delegate_to_search/SKILL.md) | [`delegate_to_search`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Orchestrator | [prepare-admin-navigation](backend/app/ai/bao/skills/orchestrator/prepare_admin_navigation/SKILL.md) | [`prepare_admin_navigation`](backend/app/ai/bao/orchestrator.py) | `model_tool` |
| Search | [find-admin-events](backend/app/ai/bao/skills/search/find_admin_events/SKILL.md) | [`find_admin_events`](backend/app/ai/bao/skills/search/find_admin_events/handler.py) | `model_tool` |
| Search | [find-admin-products](backend/app/ai/bao/skills/search/find_admin_products/SKILL.md) | [`find_admin_products`](backend/app/ai/bao/skills/search/find_admin_products/handler.py) | `model_tool` |
| Search | [find-admin-reviews](backend/app/ai/bao/skills/search/find_admin_reviews/SKILL.md) | [`find_admin_reviews`](backend/app/ai/bao/skills/search/find_admin_reviews/handler.py) | `model_tool` |
| Search | [find-admin-users](backend/app/ai/bao/skills/search/find_admin_users/SKILL.md) | [`find_admin_users`](backend/app/ai/bao/skills/search/find_admin_users/handler.py) | `model_tool` |
| Search | [get-admin-product](backend/app/ai/bao/skills/search/get_admin_product/SKILL.md) | [`get_admin_product`](backend/app/ai/bao/skills/search/get_admin_product/handler.py) | `model_tool` |
| Search | [identify-admin-product-by-image](backend/app/ai/bao/skills/search/identify_admin_product_by_image/SKILL.md) | [`identify_admin_product_by_image`](backend/app/ai/bao/skills/search/identify_admin_product_by_image/handler.py) | `model_tool` |
| Analysis | [analyze-product-performance](backend/app/ai/bao/skills/analysis/analyze_product_performance/SKILL.md) | [`analyze_product_performance`](backend/app/ai/bao/skills/analysis/analyze_product_performance/handler.py) | `model_tool` |
| Analysis | [analyze-reviews](backend/app/ai/bao/skills/analysis/analyze_reviews/SKILL.md) | [`analyze_reviews`](backend/app/ai/bao/skills/analysis/analyze_reviews/handler.py) | `model_tool` |
| Analysis | [compare-catalog-prices](backend/app/ai/bao/skills/analysis/compare_catalog_prices/SKILL.md) | [`compare_catalog_prices`](backend/app/ai/bao/skills/analysis/compare_catalog_prices/handler.py) | `model_tool` |
| Analysis | [compare-sales-periods](backend/app/ai/bao/skills/analysis/compare_sales_periods/SKILL.md) | [`compare_sales_periods`](backend/app/ai/bao/skills/analysis/compare_sales_periods/handler.py) | `model_tool` |
| Analysis | [compose-admin-report](backend/app/ai/bao/skills/analysis/compose_admin_report/SKILL.md) | [`compose_admin_report`](backend/app/ai/bao/skills/analysis/compose_admin_report/handler.py) | `model_tool` |
| Analysis | [get-sales-overview](backend/app/ai/bao/skills/analysis/get_sales_overview/SKILL.md) | [`get_sales_overview`](backend/app/ai/bao/skills/analysis/get_sales_overview/handler.py) | `model_tool` |
| Analysis | [inspect-assortment](backend/app/ai/bao/skills/analysis/inspect_assortment/SKILL.md) | [`inspect_assortment`](backend/app/ai/bao/skills/analysis/inspect_assortment/handler.py) | `model_tool` |
| Editor | [get-product-editor-context](backend/app/ai/bao/skills/editor/get_product_editor_context/SKILL.md) | [`get_product_editor_context`](backend/app/ai/bao/skills/editor/get_product_editor_context/handler.py) | `model_tool` |
| Editor | [prepare-bulk-product-change](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/SKILL.md) | [`prepare_bulk_product_change`](backend/app/ai/bao/skills/editor/prepare_bulk_product_change/handler.py) | `model_tool` |
| Editor | [prepare-gallery-change](backend/app/ai/bao/skills/editor/prepare_gallery_change/SKILL.md) | [`prepare_gallery_change`](backend/app/ai/bao/skills/editor/prepare_gallery_change/handler.py) | `model_tool` |
| Editor | [prepare-product-change](backend/app/ai/bao/skills/editor/prepare_product_change/SKILL.md) | [`prepare_product_change`](backend/app/ai/bao/skills/editor/prepare_product_change/handler.py) | `model_tool` |
| Editor | [prepare-review-change](backend/app/ai/bao/skills/editor/prepare_review_change/SKILL.md) | [`prepare_review_change`](backend/app/ai/bao/skills/editor/prepare_review_change/handler.py) | `model_tool` |

</details>

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-shared"></a>

## Inside a conversation

Chat produces two kinds of output. Text appears as it is generated. Product cards, report links and confirmation buttons come from separate structured server data. Even if a message says “price updated”, the UI still needs the operation result from the API.

| Layer | How it works |
|---|---|
| Transport | UXO uses AG-UI’s `HttpAgent`. BAO’s [`streamAdminChat`](frontend/src/features/ai-chat/bao/adminApi.ts) reads events over an authenticated request. Both use SSE. |
| Context | The [storefront](frontend/src/features/ai-chat/aiChatStore.ts) and [admin panel](frontend/src/features/ai-chat/bao/adminChatStore.ts) have separate Zustand stores. UXO history uses `sessionStorage`. The server verifies a signed `pc_ai_guest` HttpOnly cookie for guests. |
| Execution | [Run context](backend/app/ai/shared/run_context.py) and [budgets](backend/app/ai/shared/budget.py) isolate concurrent conversations. Each run has time, model request and tool call limits. |
| Proposals | [UXO](backend/app/ai/uxo/proposals.py) and [BAO](backend/app/ai/bao/proposals.py) use separate in-process registries. Each defaults to 256 entries and a 30-minute lifetime. Restarting the process may invalidate an old button. |

**Concurrent requests.** The [capacity controller](backend/app/ai/shared/concurrency.py) tracks active conversations and concurrent provider calls separately. The defaults are 16 active runs and 24 simultaneous model calls per process, with one slot in each pool reserved for BAO. Up to 32 requests may wait up to two seconds for admission. An admitted run can wait up to 15 seconds for a provider slot. These limits describe concurrency, not messages per minute.

**User-visible behavior.** A second run in the same owner’s busy thread can return `409`. Exhausted admission capacity can return `503`. Rejected requests do not run later. Store records live in PostgreSQL and Redis speeds up reads. Proposal registries and process limits are local to each replica, an important consideration when scaling beyond the local deployment.

<a id="en-photos"></a>

### Photo search and publication

**“Find a similar case”** and **“Add this photo to the listing”** start different operations. The form passes the attachment’s `purpose` to the API. Both paths use [image validation](backend/app/ai/shared/image_input.py) and Pillow decoding. Chat accepts JPEG, PNG and WebP files up to 5 MiB each, 8,192 pixels per side and 24 million pixels in total.

- **Search.** Attach one image and mention important features, for example “white with a mesh front”. Compare the specifications of the suggested models. A visual match alone cannot establish the exact SKU. The search attachment is released after processing and never enters the gallery.
- **Publish through BAO.** Select a specific product and explicitly ask to add up to two of your own photos. The [attachment store](backend/app/ai/bao/attachments.py) retains files for the [editor proposal](backend/app/ai/bao/skills/editor/prepare_gallery_change/handler.py) until confirmation, discard or expiry. Applying the change keeps the published photos in the gallery. The assistant does not generate photos.

> Visual search needs an image-capable model. The store runs locally, but inference uses an external provider that may receive request content. Use demonstration data and photos you are allowed to share.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-store"></a>

## Store features

| Area | What you can do |
|---|---|
| **PC Builder AI · UXO** | Search by photo, compare options and move a proposed build into the builder. |
| **PC Builder AI · BAO** | Find records, open filtered reports and prepare admin changes. |
| **Home page** | Navigate to components, preconfigured systems, and the PC builder through featured content and product selections. |
| **Catalog** | Search by name, use search suggestions, filter by category, manufacturer, and technical characteristics, sort results, and browse pages. |
| **Product details** | View images, descriptions, prices, availability, technical specifications, ratings, and reviews; add a product to the cart or use Buy Now. |
| **Prebuilt PCs** | Explore predefined computer configurations presented as catalog products. |
| **Builder** | Select parts for a custom configuration, see its total cost, request a compatibility check, save the configuration, and add it to the cart when the requirements are satisfied. |
| **Shopping cart** | Combine individual products and builds, edit quantities and items, review totals, and complete a simulated checkout. |
| **Customer account** | Register, sign in with a username or email, update account details and password, and manage saved builds, favorites, and reviews. |
| **Order history** | Review previous simulated orders, including snapshots of purchased items and prices at checkout. |
| **Reviews** | Read published reviews, review purchased products, edit or remove your reviews, and see store responses. |
| **Interface preferences** | Switch between Russian and English, light and dark themes, and the display currencies supported by the interface. |

<a id="en-builder"></a>

### Using the builder

In the builder, the user selects a processor, motherboard, graphics card, memory, storage, power supply, case, and cooling system. Parts can be replaced or removed, and the total cost is recalculated.

Compatibility is checked separately on the server. The system compares only specifications backed by structured evidence, such as CPU and motherboard sockets, memory type, supported form factors, connectors, and selected power limits. It distinguishes **compatible**, **incompatible**, and **insufficient information** rather than inventing missing specifications. Not every physical clearance or hardware-specific edge case can be verified.

An incomplete configuration can be saved for later. To add a build to the cart, the interface requires all component slots and a successful compatibility check; the backend repeats critical validation during cart and order operations. Saved configurations are accessible under **My Builds**.

<a id="en-checkout"></a>

### What happens during checkout

1. The customer adds products or a verified build to the cart, or selects Buy Now.
2. The backend checks product availability, current prices, and checkout conditions; for a build, it also validates its components.
3. A demonstration order is stored in PostgreSQL together with a snapshot of the purchased items and prices.
4. The customer sees the order in their account history; corresponding figures appear in administrative analytics.

Checkout **does not move real funds**, arrange shipping, or physically reserve stock. Buy Now includes protection against creating duplicate orders for the same purchase request.

<a id="en-admin"></a>

### Administration panel

The `/admin` area requires an account with the appropriate permissions. Its main capabilities include:

- **Products:** create and edit product cards, select categories and edit specifications, manage prices, activity status, images and their order; search, filter, sort, and confirm sensitive actions.
- **Users:** find and inspect accounts, manage status and blocking; role changes are restricted by owner privileges.
- **Reviews:** perform authorized moderation and store-response operations.
- **Analytics:** review order, sales, and product metrics, time-based charts, and comparisons between selected products. Figures in the demonstration database do not represent real business activity.
- **Event log:** search and filter actions by category, outcome, and date to inspect operational history.

Editing forms include deletion confirmations and protection against accidentally discarding unsaved changes where implemented.

<a id="en-demo"></a>

### Demonstration account

The original documentation for the demonstration environment identifies this account:

| Field | Value |
|---|---|
| Username | `testuser12345` |
| Password | `testtest1234` |

Availability depends on the restored database dump. You can also register a new local account to explore the registration flow. Administrative access is not granted automatically to new accounts.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-arch"></a>

## Architecture

<a id="en-services"></a>

### Services and request flow

```mermaid
flowchart TB
    CLIENT["User browser"] --> NGINX["Nginx: web server and reverse proxy"]
    NGINX --> STATIC["React and TypeScript: frontend assets"]
    CLIENT --> REQUEST["HTTP requests to the store API"]
    REQUEST --> NGINX
    NGINX --> BACKEND["FastAPI: request handling"]
    BACKEND --> SERVICE["Service layer and business rules"]
    SERVICE --> ORM["SQLAlchemy 2 and psycopg 3"]
    ORM --> DATABASE["PostgreSQL 18: primary data"]
    SERVICE --> CACHE["Redis 8: repeated-read cache"]
    BACKEND --> MEDIA["backend/media: uploaded images"]
    BACKEND --> AI["UXO · BAO"]
    AI --> MODEL["DeepSeek API"]
    AI --> SERVICE
```

**Frontend** renders pages and handles user interactions; **Nginx** serves the built application and forwards `/api` and `/media` requests to FastAPI. **Backend** validates permissions, processes requests, and enforces business rules. **PostgreSQL** persists authoritative data, **Redis** accelerates repeated reads, and uploaded image files live outside the database.

<a id="en-compat"></a>

### PC configuration validation

```mermaid
flowchart TD
    START["Choose PC components"] --> SAVE["Optionally save a non-empty configuration"]
    START --> FULL["Check whether all eight slots are filled"]
    FULL --> MISSING["Incomplete build: select the missing parts"]
    MISSING --> START
    FULL --> CHECK["Complete build: request FastAPI validation"]
    CHECK --> RULES["Compare normalized specifications"]
    RULES --> OK["Compatible: allow adding to cart"]
    RULES --> CONFLICT["Incompatible: show conflicts"]
    RULES --> UNKNOWN["Insufficient data: explain uncertainty"]
    CONFLICT --> START
    UNKNOWN --> START
```

**Why server-side validation:** the browser provides an accessible selection experience, while final decisions must use one authoritative set of catalog data and rules. This also allows the server to repeat validation on cart operations rather than trusting frontend state alone.

<a id="en-api"></a>

### API contract and client state

```mermaid
flowchart LR
    UI["React components"] --> LOCAL["Zustand: local state"]
    UI --> QUERY["TanStack Query: server data"]
    QUERY --> CLIENT["Orval: generated API client"]
    CLIENT --> VALIDATION["Zod: response validation"]
    CLIENT --> API["FastAPI: HTTP API and Pydantic"]
    API --> SERVICE["Services and business rules"]
    SERVICE --> ORM["SQLAlchemy 2"]
    ORM --> DATABASE["PostgreSQL"]
```

FastAPI exposes an OpenAPI specification; Orval uses it to generate typed request functions and React Query hooks; Zod performs runtime validation of API data. **Zustand** holds client-side state, such as the current component selection. **TanStack Query** loads, refreshes, and reuses server data. Generated code is stored under `frontend/src/api/generated/` and is not edited manually.

<a id="en-auth"></a>

### Authentication and data security

The application separates public storefront pages from private account data. Authentication uses a short-lived JWT access token kept in application memory; session renewal uses a refresh token in an **HttpOnly cookie**. Refresh-token rotation, CSRF safeguards for the relevant operations, server-side session revocation, and password hashing with **Argon2** are implemented. Permissions for private and administrative operations are verified **by the backend**, not solely by hiding interface controls.

<a id="en-cache"></a>

### Why Redis is used

```mermaid
flowchart TD
    REQUEST["Repeated request"] --> LOOKUP["Check the Redis cache"]
    LOOKUP --> HIT["Entry found: use cached data"]
    LOOKUP --> MISS["Entry missing or Redis unavailable"]
    MISS --> DATABASE["Read from PostgreSQL"]
    DATABASE --> STORE["Cache result with TTL when possible"]
    STORE --> RESPONSE["Return response"]
    HIT --> RESPONSE
    CHANGE["Data update and successful COMMIT"] --> INVALIDATION["Invalidate dependent cache entries"]
```

Redis reduces PostgreSQL load for repeated queries. Eligible reads include catalog pages, filters, product details, specifications, suggestions, published reviews, favorites, selected account metrics, administrative analytics, and reference dictionaries. Currency exchange rates also use a shared cached snapshot. Entries expire after a bounded TTL, and changes to source data trigger invalidation mechanisms after successful database transactions.

**Redis is not the source of truth:** supported read paths fall back to PostgreSQL when caching is unavailable. Authorization decisions, checkout processing, live stock, critical prices, compatibility decisions, and user-data mutations are deliberately not cached. Redis persistence is disabled; the cache repopulates automatically after a restart.

<a id="en-transactions"></a>

### How pricing works from catalog to sales report

**Follow one SSD through the store.** A shopper sees its price, saves a build and checks out. A week later an administrator changes the price and requests a sales report. The correct price depends on where you are in that journey.

1. [Currency](backend/app/services/currency_rates.py). Catalog prices and calculations use rubles. Bank of Russia rates support display in USD and EUR.
2. [Saved builds](backend/app/services/build_service.py). The server locks the owner row when enforcing the five-build limit. A cart keeps its own selection even if the original build changes. The cover uses the case photo with `constructor.png` as a fallback.
3. [Cart](backend/app/services/cart_service.py). Checkout locks cart lines, then products in ID order. It verifies expected lines, totals, stock and build compatibility. Buy Now uses an idempotency key to recognize a repeated request.
4. [Analytics](backend/app/services/analytics_service.py). Each sold line contributes a `sales_line_facts` record with a unique `source_order_item_id`. Revenue uses the sale-time price. Distinct order IDs keep an eight-part purchase from counting as eight orders. Sales history survives account deletion.

**When a write fails.** The [gallery service](backend/app/services/product_image_service.py) cleans up new files on rollback and removes replaced originals after a successful commit. [Cache invalidation](backend/app/services/cache_invalidation.py) follows transaction boundaries. The [event log](backend/app/services/event_service.py) ties successful actions to the main operation and can record a failure independently.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-tech"></a>

## Technologies and tooling

Technology names link to documentation and upstream sources. See [pyproject.toml](backend/pyproject.toml) and [package.json](frontend/package.json) for direct dependencies and scripts, and [uv.lock](backend/uv.lock) and [package-lock.json](frontend/package-lock.json) for resolved versions.

<a id="en-stack-ai"></a>

### Orchestration, models and streaming

| Technology | Purpose |
|---|---|
| **[Pydantic AI](https://ai.pydantic.dev/)**, **[AGUIAdapter](https://ai.pydantic.dev/ui/ag-ui/)** | `pydantic-ai[ag-ui]`, typed dependencies, tool registration and event streaming. [Source](https://github.com/pydantic/pydantic-ai). |
| **[DeepSeek API](https://api-docs.deepseek.com/)** | Model calls via the [backend adapter](backend/app/ai/shared/model.py). [DeepSeek](https://github.com/deepseek-ai). |
| **[AG-UI](https://docs.ag-ui.com/)**, **[@ag-ui/client](https://docs.ag-ui.com/sdk/js/client/http-agent)**, **[SSE](https://html.spec.whatwg.org/multipage/server-sent-events.html)** | Event format and [UXO client](frontend/src/features/ai-chat/aguiAdapter.ts). [Protocol source](https://github.com/ag-ui-protocol/ag-ui). |
| **[@copilotkit/react-core](https://docs.copilotkit.ai/)** | React SDK listed in the frontend manifest. Chat components are implemented in this project. [SDK source](https://github.com/CopilotKit/CopilotKit). |
| **[Pillow](https://pillow.readthedocs.io/en/stable/)** | Image validation, normalization and resizing. [Source](https://github.com/python-pillow/Pillow). |
| **[asyncio](https://docs.python.org/3/library/asyncio.html)**, **[Starlette](https://github.com/Kludex/starlette)**, **[AnyIO](https://anyio.readthedocs.io/en/stable/)** | Asynchronous HTTP, background work, task coordination and cancellation. |

<a id="en-front"></a>

### Frontend

| Technology | Purpose |
|---|---|
| **[React 19](https://react.dev/)**, **[React DOM](https://react.dev/reference/react-dom)**, **[TypeScript 7](https://www.typescriptlang.org/docs/)** | Components, rendering, and type-safe UI code. |
| **[Vite 8](https://vite.dev/guide/)**, **[@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react)** | Local development server and production builds. |
| **[Tailwind CSS 4](https://tailwindcss.com/docs)**, **[@tailwindcss/vite](https://tailwindcss.com/docs/installation/using-vite)**, **[cn](https://www.npmjs.com/package/cn)** | Styles, design tokens, and class composition. |
| **[React Router 8](https://reactrouter.com/)** | Navigation and routes for customer and administrative pages. |
| **[Zustand 5](https://zustand.docs.pmnd.rs/)** | Local application and PC builder state. |
| **[TanStack Query 5](https://tanstack.com/query/latest/docs/framework/react/overview)** | Server-state requests, refreshes, and caching. |
| **[Orval 8](https://orval.dev/)**, **[OpenAPI](https://spec.openapis.org/oas/latest.html)**, **[Zod 4](https://zod.dev/)** | Typed API generation and runtime validation. |
| **[i18next](https://www.i18next.com/)**, **[react-i18next](https://react.i18next.com/)** | Russian and English localization. |
| **[GSAP](https://gsap.com/docs/v3/)**, **[Motion](https://motion.dev/docs/react)** | Interface motion and transitions. |
| **[Recharts](https://recharts.github.io/)** | Administrative analytics charts. |
| **[Sonner](https://sonner.emilkowal.ski/)** | User-facing notifications. |
| **[React Icons](https://react-icons.github.io/react-icons/)** | UI icons. |
| **[date-fns](https://date-fns.org/)**, **[react-datepicker](https://github.com/Hacker0x01/react-datepicker)** | Date handling and date-selection UI. |
| **[@fontsource-variable/inter](https://fontsource.org/fonts/inter)**, **[@fontsource-variable/tektur](https://fontsource.org/fonts/tektur)**, **[@fontsource/russo-one](https://fontsource.org/fonts/russo-one)** | Bundled local fonts. |
| **[react-is](https://www.npmjs.com/package/react-is)** | Supporting React package. |
| **[@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node)**, **[@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react)**, **[@types/react-dom](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom)** | Environment and UI declarations from [DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped). |

<a id="en-back"></a>

### Backend and data

| Technology | Purpose |
|---|---|
| **[Python 3.15](https://docs.python.org/3.15/)**, **[FastAPI](https://fastapi.tiangolo.com/)**, **[Uvicorn](https://github.com/Kludex/uvicorn)** | Backend language, web API, and HTTP server. |
| **[Pydantic 2](https://docs.pydantic.dev/latest/)**, **[Pydantic Settings](https://docs.pydantic.dev/latest/concepts/pydantic_settings/)**, **[email-validator](https://github.com/JoshData/python-email-validator)** | Schemas, validation, and configuration. |
| **[SQLAlchemy 2](https://docs.sqlalchemy.org/en/20/)**, **[psycopg 3](https://www.psycopg.org/psycopg3/docs/)**, **[PostgreSQL 18](https://www.postgresql.org/docs/18/)** | Models, transactions, and persistent relational storage. |
| **[Alembic](https://alembic.sqlalchemy.org/en/latest/)** | Database schema migrations during maintenance. |
| **[Redis 8](https://redis.io/docs/latest/)**, **[redis-py](https://redis.readthedocs.io/en/stable/)** | Server-side caching and invalidation. |
| **[PyJWT](https://pyjwt.readthedocs.io/en/stable/)**, **[pwdlib](https://github.com/frankie567/pwdlib)**, **[Argon2](https://github.com/P-H-C/phc-winner-argon2)** | Tokens, password hashing, and session security. |
| **[HTTPX](https://www.python-httpx.org/)** | External HTTP requests for exchange rates. |
| **[python-multipart](https://github.com/Kludex/python-multipart)** | Form handling and image uploads. |
| **[uv](https://docs.astral.sh/uv/)**, **[uv.lock](https://docs.astral.sh/uv/concepts/projects/layout/)** | Python dependency management and reproducible resolution. |
| **[Poe the Poet](https://poethepoet.natn.io/)** | Local development and quality-check commands from `pyproject.toml`. |

<a id="en-qa"></a>

### Deployment, testing, and code quality

| Tool | Purpose |
|---|---|
| **[Docker](https://docs.docker.com/)**, **[Docker Compose](https://docs.docker.com/compose/)** | Build and run four connected containers. |
| **[Nginx](https://nginx.org/en/docs/)** | Serve production frontend files and reverse-proxy the API. |
| **[Node.js 24](https://nodejs.org/docs/latest-v24.x/api/)**, **[npm](https://docs.npmjs.com/)** | Install and build the frontend inside Docker. |
| **[Vitest 5](https://vitest.dev/guide/)**, **[React Testing Library](https://testing-library.com/docs/react-testing-library/intro/)**, **[jest-dom](https://github.com/testing-library/jest-dom)**, **[user-event](https://testing-library.com/docs/user-event/intro/)**, **[jsdom](https://github.com/jsdom/jsdom)** | UI testing. |
| **[pytest](https://docs.pytest.org/en/stable/)**, **[pytest-asyncio](https://pytest-asyncio.readthedocs.io/en/stable/)**, **[pytest-cov](https://pytest-cov.readthedocs.io/en/latest/)**, **[HTTPX](https://www.python-httpx.org/)** | Backend unit and integration testing. |
| **[Oxlint](https://oxc.rs/docs/guide/usage/linter.html)**, **[Ruff](https://docs.astral.sh/ruff/)**, **[mypy](https://mypy.readthedocs.io/en/stable/)**, **[TypeScript compiler](https://www.typescriptlang.org/docs/handbook/compiler-options.html)** | Linting, formatting, and static checks. |
| **[Semgrep](https://semgrep.dev/docs/)** | Additional security-oriented static analysis in the configured code-checking workflow. |
| **[Swagger UI](https://swagger.io/tools/swagger-ui/)** | Interactive HTTP API documentation. |
| **[Gitleaks](https://github.com/gitleaks/gitleaks#usage)** | Scans for accidentally committed secrets. [Source and rules](https://github.com/gitleaks/gitleaks). |
| **[esbuild](https://esbuild.github.io/)** | Build utility listed in npm installation permissions. |
| **[Mermaid](https://mermaid.js.org/)** | Architecture and sequence diagrams in this README. |

Gitleaks and [Semgrep](https://github.com/semgrep/semgrep) supplement local checks when their hooks are configured. Application lint commands run separately.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-docker"></a>

## Quick start on your computer

**To browse the store, you only need Docker Desktop (or Docker Engine with Compose), an extracted project archive, and a `.env` configuration file.** You do not need to install Python, Node.js, npm, uv, Nginx, PostgreSQL, or Redis separately.

<a id="en-docker-how"></a>

### How the four containers work together

[Compose](compose.yaml) waits for PostgreSQL and Redis to become healthy before starting the API. Once the backend passes `/health/db`, the web server starts. Both orchestrators run inside `backend`. DeepSeek provides inference through its external API.

| Service | Host → container port | Build and storage |
|---|---|---|
| `db` | `55432 → 5432` | `postgres:18.6`, `postgres_data` volume. The [initializer](database/init-db.sh) restores the snapshot on an empty volume. |
| `redis` | `6379 → 6379` | `redis:8-alpine`, 256 MB, `allkeys-lru` eviction, no disk persistence. |
| [`backend`](backend/Dockerfile) | `8000 → 8000` | Python 3.15, `uv sync --frozen --no-dev --no-install-project` and unprivileged Uvicorn. Media files are mounted from the host. |
| [`frontend`](frontend/Dockerfile) | `80 → 80` | Node.js 24 builds `dist`. [Nginx](frontend/nginx.conf) serves the SPA and proxies `/api/` and `/media/`. |

<a id="en-download"></a>

### 1. Get the project

Download the ZIP from the [repository](https://github.com/Addqd/configurable-pc-store) (**Code → Download ZIP**) and extract it. Verify that `compose.yaml` and the `frontend/`, `backend/`, and `database/` folders are present, including `database/pc_builder.dump` and `database/init-db.sh`. Open PowerShell or another terminal **in the extracted project's root directory**.

For the AI-enabled version, verify that `backend/app/ai/` contains `shared/`, `uxo/` and `bao/`.

<a id="en-env"></a>

### 2. Create `.env`

Create a file named **`.env`** next to `compose.yaml` with the following content:

```dotenv
POSTGRES_DB=pc_builder
POSTGRES_USER=pc_builder
POSTGRES_PASSWORD=REPLACE_WITH_YOUR_OWN_STRONG_PASSWORD
JWT_SECRET_KEY=REPLACE_WITH_A_RANDOM_PRIVATE_SECRET_OF_AT_LEAST_32_CHARACTERS
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
```

Replace both placeholders with **your own** secrets; `JWT_SECRET_KEY` must have at least 32 characters. Keep `.env` out of Git and do not share it. The container-to-container database and Redis addresses are already configured in `compose.yaml` (`db:5432` and `redis:6379`). The local HTTP configuration uses `APP_ENV=development` and `COOKIE_SECURE=false`.

**This is a required setup step:** the current Compose configuration does not generate secrets for you. Installation therefore requires a `.env` file and then **one startup command**.

<a id="en-keys"></a>

#### Connecting PC Builder AI

The storefront and builder work without a model key. To get responses in both chats, set your own `DEEPSEEK_API_KEY`. Provider requests may incur charges. Pass the key only to `backend`. Keep it out of `VITE_*`, the client bundle and screenshots.

**If you have an older checkout**, verify that `services.backend.environment` in `compose.yaml` includes both lines below. Declaring variables in the root `.env` alone does not pass them to the container.

```yaml
DEEPSEEK_API_KEY: "${DEEPSEEK_API_KEY:-}"
DEEPSEEK_MODEL: "${DEEPSEEK_MODEL:-deepseek-flash}"
```

The chat-enabled Nginx configuration has separate rules for `/api/v1/ai/chat` and `/api/v1/admin/ai/chat`. Both disable request and response buffering and set `proxy_read_timeout` to `330s`. Body limits accommodate one UXO photo or up to two BAO photos plus form data. If text arrives all at once or the proxy returns `413` for a valid upload, check the matching route in `frontend/nginx.conf`.

<a id="en-up"></a>

### 3. Start the entire store

With Docker Desktop running, execute from the project root:

```powershell
docker compose up -d --build
```

Docker builds Frontend and Backend and starts **PostgreSQL, Redis, Backend, and Frontend (Nginx)**, checking service dependencies. On first initialization of an **empty** PostgreSQL volume, `database/init-db.sh` restores schema and demonstration records from `database/pc_builder.dump`. For this distribution, running Alembic, `uv run poe dev`, or `npm run dev` separately is **not required**.

| Address | Purpose |
|---|---|
| **http://localhost** | Storefront (port 80). |
| **http://localhost:8000/docs** | Swagger UI API documentation. |
| **http://localhost:8000/health/db** | Backend-to-PostgreSQL connectivity check. |

Ports `80`, `8000`, `55432`, and `6379` must be available. The provided port mappings use `127.0.0.1`, so the deployment is accessible **from the same computer**, not from the public internet.

<a id="en-down"></a>

### 4. Inspect and stop

```powershell
docker compose ps
docker compose logs --tail=100 backend
```

Normally, `db` and `backend` pass their health checks, `redis` is ready, and `frontend` is running. Stop and remove containers **without deleting the database**:

```powershell
docker compose down
```

Start them again with `docker compose up -d`. **Do not run `docker compose down -v`** if you want to preserve your data: `-v` deletes the named `postgres_data` volume.

<a id="en-data"></a>

### Important notes about demonstration data

- **Database restore happens once.** `pg_restore` runs only when PostgreSQL initializes a new empty volume. Re-running Compose or rebuilding images **does not overwrite** existing records. The dump reflects the data at the time it was exported, not subsequent changes.
- **Photos are separate from the dump.** Administrator-uploaded files live under `backend/media/`, which is excluded from Git. These files may be absent from a GitHub ZIP. Database rows can reference photos even when their actual image files are missing. To display the original photos, separately provide the matching files under `backend/media/`. Bundled frontend images and placeholders do not replace missing originals.
- **Media persists on the host.** The `./backend/media` folder is bind-mounted into the backend container. On Linux, ensure that the backend's unprivileged user can write to that directory.
- **The cache is temporary.** Redis does not persist data to disk; cached entries are rebuilt as requests arrive.
- **Schema upgrades are separate.** Restoring a dump to an empty volume does not automatically apply future migrations to an existing database.
- **A basic verification path:** open the homepage, catalog, and a product; sign in with the demo account or create a new account; try the builder and cart. Gallery completeness depends on the presence of files under `backend/media`.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-dev"></a>

## Development and checks

Docker is the primary way to **run the portfolio demonstration**. Direct source-code development uses separate commands.

For development, install Python 3.15, uv, Node.js 24 and npm. To run just the data services, use `docker compose up -d db redis` from the root. Check that the local API configuration points at the published PostgreSQL and Redis ports. Start backend and frontend from the project root in separate terminals.

| Area | Commands | Purpose |
|---|---|---|
| Backend | `cd backend` → `uv sync` → `uv run poe dev` | Install dependencies and run FastAPI with auto-reload. |
| Backend | `uv run poe check` | Ruff lint → formatting check → mypy → pytest. |
| Backend | `uv run poe test`, `uv run poe coverage` | Tests and coverage report. |
| Frontend | `cd frontend` → `npm ci` → `npm run dev` | Install dependencies and run Vite. |
| Frontend | `npm run lint`, `npm run test:run`, `npm run build` | Lint, test, and production build. |
| API | `npm run api:generate` from `frontend/` | Regenerate Orval code from the running OpenAPI endpoint. |
| Backend | `uv run poe lint`, `uv run poe format-check`, `uv run poe typecheck` | Run lint, formatting and type checks individually without rewriting files. |

The standard frontend dev server runs at `http://localhost:5173` and the backend at `http://127.0.0.1:8000`. When running outside Docker, the backend reads local database settings from `.env`. This is a **separate** development workflow and is not required for a portfolio visitor. Be aware of port conflicts when running development and containerized servers simultaneously.

Integration tests that modify data require an **isolated PostgreSQL test database** and `PC_BUILDER_TEST_DATABASE_URL`. Never point these tests at the demonstration or production database: the project validates test database names to prevent destructive test operations on the main store.

<a id="en-verify"></a>

### Verifying the assistants

- **UXO.** Compare two known models and verify the price difference against their cards. Ask for a single replacement in the builder, check the total, apply it and undo. Confirm the other slots stayed intact.
- **BAO.** Sign in with an account that has admin access. Request sales for a specific period, open the report from chat and compare filters. Request a product edit, discard it and confirm the record stayed unchanged.

**Scenario tests** · [repeated application](backend/tests/ai/test_proposal_idempotency.py) · [catalog and images](backend/tests/ai/test_catalog_batch_visual_search.py) · [BAO capacity](backend/tests/ai/test_bao_capacity_reservation.py) · [run lifecycle](backend/tests/ai/bao/test_bao_run_lifecycle.py) · [attachment ownership](backend/tests/ai/bao/test_attachment_ownership_lifecycle.py) · [admin client](frontend/src/features/ai-chat/bao/adminApi.test.ts).

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

<a id="en-tree"></a>

## Repository structure

```text
configurable-pc-store/
├── backend/
│   ├── app/
│   │   ├── ai/
│   │   │   ├── shared/       # Model, capacity, images and events
│   │   │   ├── uxo/          # Storefront, prompts/ and skills/
│   │   │   └── bao/          # Admin, prompts/ and skills/
│   │   ├── api/              # HTTP routes
│   │   ├── core/             # Configuration, sessions, cache
│   │   ├── db/               # PostgreSQL connection
│   │   ├── models/           # SQLAlchemy models
│   │   ├── schemas/          # Pydantic schemas
│   │   └── services/         # Business logic
│   ├── alembic/              # Database migrations
│   ├── media/                # Uploaded files (not in Git)
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── uv.lock
├── frontend/
│   ├── src/
│   │   ├── api/generated/    # Orval client
│   │   ├── components/       # UI components
│   │   ├── features/ai-chat/ # UXO, bao/, shared/
│   │   ├── i18n/             # Translations
│   │   ├── pages/            # Store and admin pages
│   │   ├── router/           # Routes
│   │   └── stores/           # Zustand
│   ├── Dockerfile
│   ├── nginx.conf
│   └── package.json
├── database/
│   ├── init-db.sh            # Empty-volume DB restoration
│   └── pc_builder.dump       # Demonstration database snapshot
├── docs/                     # Technical and design materials
├── scripts/                  # Supporting utilities
├── compose.yaml              # All four services
├── .dockerignore             # Docker build exclusions
└── README.md
```

<a id="en-scope"></a>

## Distribution scope and hosting

**The project is complete within its local demonstration scope.** UXO compares products in conversation. The distribution excludes a standalone comparison page and a public build marketplace. It processes no real payments, deliveries or physical inventory movements. Orders and analytics use demonstration data. When DeepSeek is connected, model requests are real.

The project **can be adapted for a VPS**, but the current Compose setup is intended for a local computer. Public hosting, a domain, HTTPS, production secret management, backups, monitoring, and network perimeter security are not included. Do not treat the local cookie and port settings as internet-ready configuration.

<a id="en-rights"></a>

## Authorship and rights

**Author and rights holder of the original source code, architecture, and documentation: [Addqd](https://github.com/Addqd).**

**© 2026 Addqd. All rights reserved. / Все права защищены.**

The source code is published for portfolio review. Reading it and running it locally for evaluation are permitted; no general open-source license for redistribution, use in third-party products, or commercial exploitation is granted. Contact the author for further permissions. Third-party trademarks and materials remain the property of their respective owners.

[↑ English contents](#en-index) · [Back to top](#top) · [Русский](#ru-index)

---

<div align="center">

**PC Builder & Store · Portfolio Demonstration · © 2026 [Addqd](https://github.com/Addqd)**

</div>
