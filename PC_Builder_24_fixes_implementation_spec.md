# PC Builder — спецификация реализации 24 исправлений

**Статус:** проект технического задания для Pi-агента; изменения в репозиторий не вносились.  
**Проверенная основа:** `Addqd/configurable-pc-store`, `main` на коммите `1dcd370c1afa511e59c543c880da6425d0f2150f`, 02.12.2026.  
**Цель:** по каждому дефекту задан конкретный способ изменения кода, границы ответственности, ожидаемый контракт и воспроизводимый регрессионный тест. «Починил иначе» не считается выполнением спецификации без отдельного согласования.

> **Принципиально:** это технический проект исправлений, **а не отчёт о реализованных или выполненных тестах**. Наблюдения относятся к указанному коммиту; непосредственно перед работой исполнитель обязан сверить актуальное содержимое файлов. Если часть уже исправлена, не создавать дублирующих реализаций, а доказать выполнение перечисленных критериев. Ниже не заявляется, что интеграционные сценарии успешно прошли: работающий backend с реальной БД во время подготовки документа не запускался.

## 0. Жёсткие ограничения и критерии работы

### 0.1. Структура БД: не трогать

**Без исключений:**

- **Не создавать, не запускать и не исправлять миграции Alembic.**
- **Не менять PostgreSQL DDL:** таблицы, колонки, ограничения, индексы, типы, триггеры, расширения и существующие схемы.
- **Не добавлять и не изменять объявления SQLAlchemy ORM-моделей ради изменения структуры БД.** В частности, не добавлять `version`, `row_version`, `stock_snapshot`, `quote_id`, `request_id` или `is_available` как колонки.
- Не сбрасывать, не пересоздавать, не очищать существующую БД и не изменять тестовые/производственные данные без необходимости тестового сценария.
- Разрешено изменить **существующие сервисы**, SQLAlchemy `select`/`update`/`with_for_update`, FastAPI endpoints, Pydantic request/response-модели, frontend types, клиентские и серверные тесты, конфигурацию стороннего кэша/Redis при реализации rate limiting. Pydantic DTO — **не ORM**.
- Переиспользовать `Product.updated_at`, `Review.updated_at`, `User.updated_at`, `Product.is_active`, `CartItem.build_snapshot`, `OrderItem.image_url_snapshot`, существующие связи и ограничения.

### 0.2. Базовые правила разработки

- **Окружение Pi:** Windows 10, PowerShell. Никаких команд Git/GitHub, включая `git status`, `git diff`, `git checkout` и т. п.; никаких временных каталогов вне рабочего проекта. Разрешённые команды dev-серверов: frontend `npm run dev`, backend `uv run poe dev`. Не запускать второй экземпляр при занятом порте. После тестов завершать **только собственные** процессы по PID; не гасить чужие серверы.
- Backend: FastAPI, Pydantic v2, SQLAlchemy 2, psycopg, PostgreSQL. Frontend: React 19, TypeScript, React Router 8, TanStack Query v5, Zustand 5, Zod v4, Orval. Тесты: pytest, Vitest/React Testing Library; Playwright E2E при наличии инструментов.
- Не править `frontend/src/api/generated/` вручную. После изменения OpenAPI запускать штатное `npm run api:generate` **при работающем согласованным способом backend**. Не запускать backend исключительно в обход проекта. Если генерация невозможна — зафиксировать блокер, а не создавать самодельный несовместимый контракт.
- Не переписывать дизайн и не вводить мобильные требования. Сохранить Sonner, язык RU/EN, ErrorPage, skeleton, права администратора, сессионную изоляцию и корректный гостевой режим.
- **Утверждённое поведение конфигуратора №9 не менять:** существующие правила проверки совместимости и допуска к корзине остаются. Ограничение пяти сохранённых сборок остаётся. Не внедрять восстановление пароля/email verification или другие несвязанные функции.
- Не использовать широкую очистку QueryCache. Сохранить существующий `clearPrivateQueryCache()` и механизмы `currentSessionIdentity()/isCurrentSession()`.
- Не выдавать HTTP 200 и success toast до фактического подтверждения серверной операции. Ошибки 409/422/429/5xx различать и показывать в соответствующих сценариях.
- При каждом изменении API проследить за frontend DTO, обработкой ошибки, инвалидацией кэша и тестами; одну серверную заплатку без цепочки потребителей не считать закрытием.

### 0.3. Состав и приоритет

**24 активных пункта:** `1,2,3,4,5,6,8,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26`.

- №7 закрыт через `.gitignore`; не делать новых задач по нему. Уже отслеживаемые Git файлы сами из индекса не исчезают, но это **вне данного перечня** и не разрешает агенту Git-команды.
- №9 **не баг**; никаких исправлений и смены правил конфигуратора.
- №26: у исходной гипотезы о `IntegrityError` **нет подтверждённого воспроизведения**. Кодовое упрощение и тесты включены, но не разрешается изображать гипотезу доказанной ошибкой.
- Защиту от потери изменений в административных формах выполнять по явно согласованным правилам: **создание нового товара — предупреждать до успешного создания всегда**, редактирование — **только при фактически несохранённых изменениях**.

### 0.4. Общие критерии Done для каждого пункта

1. Есть отдельный регрессионный тест исходного сценария с проверкой реального результата, а не только вызова обработчика.
2. Для конкурентных/транзакционных ошибок — тест с двумя независимыми `Session` и реальным PostgreSQL, где это необходимо; `MagicMock` не доказывает отсутствия гонки.
3. Проверены успешный, отказной и повторный сценарии, включая 401/403/409/422/500 и сетевую ошибку, где применимо.
4. Frontend тесты проверяют **содержимое и доступность** экрана после ошибки; backend тесты — **конечное состояние БД**.
5. Нет ненужных дополнительных запросов, повторных toast, очистки чужих сессий или скрытого изменения утверждённых бизнес-правил.
6. Команды контроля качества: `npm run lint`, `npm run test:run`, `npm run build`; `uv run poe lint`, `uv run poe format-check`, `uv run poe typecheck`, `uv run poe test`. Зафиксировать результаты, не заявлять пройденные тесты без запуска.

### 0.5. Комбинированная архитектура: согласовать перед реализацией

Исправления **№1,2,3,4,5,12,23** тесно связаны. Вводится единая операция полного сохранения товара и единая транзакционная блокировка галереи; старые endpoints остаются доступными только при корректном соблюдении блокировок и timestamps. **№15,16,22** используют общий расчёт корзины и availability. Не реализовать их тремя независимыми расчётами. **№8,10,14,17,18,19** используют существующий Zustand builder и сессионные механизмы. Рекомендуемый порядок работ: сначала backend контракты и проверки, затем frontend, затем тесты сквозных сценариев.

---

## №1 — Галерея товара не должна изменять сервер до общего «Сохранить»

**Код:** `frontend/src/pages/admin/AdminProductFormPage.tsx`, `frontend/src/components/admin/ProductGalleryEditor.tsx`.

**Нынешний дефект:** edit-форма прямо в `handleAddFiles`, `reorder`, `confirmRemoveImage` выполняет `uploadImage`, `reorderImages`, `deleteImage` мутации, независимо от основной формы.

**Обязательная реализация:**

1. Оставить существующий `GalleryItem { key,id?,url?,file?,previewUrl?,altText?,... }`. В `AdminProductFormPage` хранить единственный `items: GalleryItem[]` как **локальный черновик**. `id` означает сохранённую фотографию; `file` — ещё не загруженный файл.
2. `handleAddFiles()` выполняет существующую проверку JPEG/PNG/WebP, 5 MB, общего лимита 10 и добавляет `{ key: nextGalleryKey(), file, previewUrl: URL.createObjectURL(file) }` в `items`. **Не вызывает API**.
3. `reorder(fromIndex,toIndex)` только переставляет элементы массива `items`; Drag-and-Drop в `ProductGalleryEditor` и маркировку внутреннего переноса оставить. **Не вызывает API**.
4. `removeItem(key)` для `file` удаляет локальный элемент и освобождает `URL.revokeObjectURL(previewUrl)`. Для `id` сохраняет существующее подтверждение удаления, но после согласия **только удаляет элемент из `items`**. Физическое удаление сервера делается в №2 после общего save.
5. Удалить из UI-пути галереи `uploadPending`, `retryUploads`, `retryItem`, `retryOrder`, `persistOrderIds`, немедленные upload/delete/reorder и связанные сообщения о **уже сохранённой** фотографии. Не удалять необходимую файловую валидацию и корректную очистку object URL.
6. При отмене/уходе — discard локального черновика и `revokeObjectURL`; не исполнять компенсирующие HTTP-запросы, поскольку никакого серверного изменения быть не должно. При неуспешном общем save сохранить все `File`, порядок и удаления в черновике для повторной попытки.
7. Первая фотография массива всегда обложка, без дополнительного отдельного флага сохранения. При `items.length===0` сохранить существующий placeholder.

**Тесты:** редактирование + загрузка/удаление/перетаскивание без save → **0 write-запросов**; после отмены и повторного входа исходная галерея; после save единый endpoint №2, затем тот же порядок. Проверить локальный object URL cleanup на unmount. Не показывать успешный upload-toast до основного commit.

## №2 — Единый атомарный create/update товара с изображениями

**Код:** `backend/app/api/admin/products.py`, `backend/app/services/product_admin_service.py`, `backend/app/services/product_image_service.py`, `backend/app/schemas/admin_products.py`, `frontend/src/pages/admin/AdminProductFormPage.tsx`, `frontend/src/api/transport.ts`, `frontend/orval.config.ts`.

**Конкретный API, не изобретать альтернативный:**

- `POST /api/v1/admin/products/full` → `201 AdminProductDetailOut`.
- `PUT /api/v1/admin/products/{product_id}/full` → `200 AdminProductDetailOut`.
- `Content-Type: multipart/form-data` с частью `metadata` (JSON UTF-8 строка) и повторяющимися частями `files` (файлы).
- В FastAPI: `metadata: Annotated[str, Form()]`, `files: Annotated[list[UploadFile] | None, File()] = None`; JSON валидировать **явно** через Pydantic `.model_validate_json(metadata)`; ошибки возвращать 422. Не добавлять `Body()` JSON поверх multipart: FastAPI так не обрабатывает.
- Для update JSON:

```json
{
  "expected_updated_at": "2026-12-01T10:20:30.123456Z",
  "product": { "name": "...", "price": "123.45", "characteristics": [] },
  "gallery": [
    { "kind": "existing", "image_id": 9 },
    { "kind": "new", "upload_index": 0, "alt_text": null },
    { "kind": "existing", "image_id": 7 }
  ]
}
```

- Для create — та же `product` с текущей структурой `AdminProductCreate`, `gallery` содержит только `kind=new`; `expected_updated_at` отсутствует.
- **Порядок в `gallery` является целевым порядком:** нет дополнительных параллельных `reorder` запросов. Поле `product` принимает текущие `AdminProductCreate`/`AdminProductUpdate` (сохранять семантику `characteristics` и `remove_characteristics`).
- Pydantic DTO: `FullProductCreateMetadata`, `FullProductUpdateMetadata`, `DesiredGalleryItem`. `kind: Literal['existing','new']`; валидация требует соответственно `image_id` или `upload_index`. Эти DTO **не являются ORM** и не меняют БД.

**Алгоритм endpoint до записи в БД:**

1. Распарсить metadata. Валидировать `0<=len(gallery)<=10`, недублирование `image_id`, индексы новых файлов — точно диапазон `0..len(files)-1` без пробелов и повторов, а также отсутствие неиспользованных `files`.
2. Применить имеющуюся проверку сигнатуры файлов и ограничения 5 MB в `product_image_service.save_upload()`; не доверять `UploadFile.content_type` и имени. Не вводить временные файлы вне проектного `MEDIA_ROOT`.
3. При edit проверить, что каждый `existing.image_id` принадлежит именно указанному товару. Появление ID другого товара → 422/404 без побочных эффектов.
4. Не делать `db.commit()` в сервисных функциях; `get_db_session()` уже управляет единым commit/rollback на запрос. Любая ошибка внутри одного запроса откатывает **все** SQL-изменения.

**Алгоритм create:** `product_admin_service.create_product(db,actor,AdminProductCreate)` → получить созданный `Product` → последовательно `product_image_service.save_upload(db,actor,product,files[i],alt_text)` по `gallery` → построить итоговые `image_id` → существующим `reorder_images` упорядочить → сериализовать `AdminProductDetailOut` → единый commit посредством dependency. Создание не должно возвращать 201 до прохождения всех этапов.

**Алгоритм update:** заблокировать строку `Product` через `select(Product).where(Product.id==id).with_for_update()`; сверить `expected_updated_at` по №4 **до** любых мутаций; существующую `update_product()` использовать для полей/характеристик; удалить изображения, отсутствующие в target gallery, через `product_image_service.delete_image`; `db.refresh(product,['images'])`; добавить новые файлы через `save_upload`; применить итоговый список `image_id` через `reorder_images`; при реальном изменении обновить timestamp по №5. **Нельзя отсылать update-продукт отдельно от галереи.**

**Важный порядок для существующего UNIQUE `uq_product_images_order`:** сначала удалить ненужные строки и `flush`, потом добавить новые с временными обычными положительными индексами через существующий `save_upload`, потом применить `reorder_images`, уже использующий **двухфазное смещение `sort_order`**. При `gallery=[]` не вызывать `reorder_images` с пустым набором. При no-op не трогать timestamp.

**Файловая транзакционность:** обязательно переиспользовать уже существующие `queue_created_file` / `queue_managed_file_deletion` и SQLAlchemy Session event handlers. Они откатывают созданные файлы и удаляют старые **только после внешнего commit**. Не удалять эти hooks и не делать `Path.unlink()` для старых изображений до commit. Это компенсация между PostgreSQL и файловой системой, а не полная файловая ACID-транзакция. В №12 также добавить проверку ссылок из заказов до планирования удаления.

**Frontend:** `handleSubmit()` ставит синхронный `savingRef.current=true`, собирает metadata и `FormData`, добавляет `metadata` и `files` в индексном порядке, отправляет **одну** мутацию через существующий `apiFetch`/Orval. **Не устанавливать Content-Type вручную** — браузер сам задаёт boundary. При success: заменить baseline из ответа, обновить нужные query keys, освободить preview URL, один success toast, переход на edit после create. При error: оставить все файлы, поля, порядок, пометки удаления и dirty-state, показать сообщение. При `finally` — снять synchronous lock.

**Не делать фиктивную exactly-once гарантию:** у текущей схемы нет постоянного ключа идемпотентности создания товара. При сетевом таймауте **после** commit сервер мог создать товар. Не выполнять автоматический повтор POST; показать «результат создания не подтверждён; проверьте список товаров» и оставить черновик. Не добавлять `request_id` в БД. Если пользователь сознательно повторяет создание, обрабатывать возможный конфликт `sku`/`slug` как 409. Нельзя обещать, что идентичное повторное создание всегда будет распознано.

**Тесты:** создание с 3 изображениями, неверный `upload_index`, дубли ID, чужая фотография, сверхлимит, повреждённый JPEG, ошибка второй загрузки, ошибка reorder, откат БД и файлов, успешный update со смешанным existing/new, никакой частичной записи и отсутствие ложного success; исходные тесты `backend/tests/test_product_images.py` сохранить.

## №3 — Защита при уходе из формы создания/редактирования

**Код:** `frontend/src/App.tsx`, `frontend/src/pages/admin/AdminProductFormPage.tsx`, `frontend/src/navigation/RouteScrollManager.tsx`; новый узкий hook `frontend/src/hooks/useUnsavedChangesGuard.ts` допустим.

**Обязательное бизнес-правило:**

- **Create:** `shouldBlock = !creationSucceeded` — предупреждать даже для пустой формы. Успех считается только при полном подтверждённом создании №2.
- **Edit:** `shouldBlock = normalizedCurrentDraft !== normalizedServerBaseline`. Если внесённое изменение полностью отменили, `shouldBlock=false`. Признак «хотя бы однажды вызывался onChange» запрещён.
- В baseline включить **все** поля, цену в канонической decimal-записи, характеристики/удаления, `existing image_id` в порядке, `altText`, локальные новые файлы по устойчивым `key`. Цена `100,00`/`100.00` сравнивается по каноническому значению при учёте языка, а не по произвольной строке; при невалидном вводе использовать исходный текст как признак несохранённого черновика.
- Пока edit-запрос не завершён, не считать `EMPTY_FORM` истинным baseline.

**React Router:** текущий `BrowserRouter + Routes` в Declarative Mode не позволяет штатно использовать `useBlocker` для внутренних переходов. Перенести дерево маршрутов на `createBrowserRouter([...])` + `RouterProvider`, `Outlet` в layout. Сохранить **точно** существующие пути и компоненты `AdminGate`, `RouteScrollManager`, `FullscreenErrorContext`, `RouteErrorBoundary`, `AppStateEffects`, `AuthModalHost`, `Toaster`, `QueryClientProvider`. При миграции не пересоздавать router на каждый рендер; маршрутизатор объявить на уровне модуля или в стабильном singleton. Не использовать `unstable_usePrompt`/`window.confirm` для внутренних переходов.

**Hook:** `useBlocker(({currentLocation,nextLocation}) => shouldBlock && (currentLocation.pathname+currentLocation.search !== nextLocation.pathname+nextLocation.search))`. Учесть, что изменение вкладки `?tab=reviews` внутри страницы товара может скрыть форму: **если скрытие размонтирует черновик, считать это уходом**; либо сохранять форму смонтированной и не предупреждать. При `blocker.state==='blocked'` показать существующий по стилю `AdminDialog` с кнопками: «Остаться» → `blocker.reset()`, «Покинуть» → `blocker.proceed()`; повторный клик блокировать.

**Refresh/close:** `useBeforeUnload` или `addEventListener('beforeunload')` с cleanup; при `shouldBlock` выполнить `preventDefault(); event.returnValue=''`. Современный браузер сам контролирует отображение предупреждения и может требовать пользовательского взаимодействия — не обещать кастомный диалог при закрытии вкладки.

**Сохранение:** успешный ответ полного save обновляет baseline и `creationSucceeded`, после чего программная навигация не перехватывается. `409`, `422`, сетевая ошибка — baseline НЕ обновлять. Для старого состояния `createdProduct` убрать зависимость UX от многошаговой дозагрузки: единый endpoint решает её полностью.

**Тесты:** пустой create + Link/Back → блокировка; edit без изменений → свободный переход; имя изменили → блокировка; вернули имя → свободный; изменили галерею/характеристику → блокировка; Cancel оставляет всё; Confirm завершает именно ожидающую навигацию; успешный create → переход без предупреждения; неуспешный create/edit → предупреждение остаётся; beforeunload включён только при `shouldBlock`; также проверить повторный Back и внутренний переключатель вкладок.

## №4 — Два администратора не могут перезаписать изменения друг друга

**Код:** `backend/app/services/product_admin_service.py`, `backend/app/api/admin/products.py`, `backend/app/schemas/admin_products.py`, `frontend/src/pages/admin/AdminProductFormPage.tsx`.

**Схему БД не менять.** `Product.updated_at` уже есть в `AdminProductDetailOut`. В полном update №2 обязательно требовать `expected_updated_at`, полученный в GET. Frontend держит **исходную ISO-строку без прогонки через JavaScript Date**, иначе потеряется микросекундная точность. Pydantic `datetime` парсит её на сервере; обе стороны сравниваются как UTC-aware значения.

**Под блокировкой** `select(Product).where(Product.id==product_id).with_for_update()`:

1. Загрузить текущее `updated_at` **после** получения блокировки.
2. Сравнить с `expected_updated_at`.
3. При несовпадении `raise ConflictError(...)`, HTTP **409**, не менять поля, характеристики и изображения.
4. При совпадении применять полную операцию №2; при фактическом изменении монотонно обновить timestamp №5 внутри **той же транзакции**.
5. На frontend 409 **не обнуляет черновик**, не запускает автоматический retry и не заменяет введённые данные. Показывает конфликт и кнопку «Загрузить актуальную версию» с явным предупреждением о замене локального draft.

**Legacy endpoints:** существующий `PATCH /products/{id}`, `POST/DELETE/PUT images` продолжают существовать. Чтобы они не обходили защиту, предусмотреть явное условие актуальности для операций редактирования через обязательный заголовок `If-Unmodified-Since` либо эквивалентный `expected_updated_at` в body; без precondition отклонять внешние конкурентно-чувствительные записи как **428 Precondition Required**. При несовпадении — 409. Адаптировать вызывающие места и контрактные тесты. Административную деактивацию со списка товаров тоже выполнять под Product lock и обновлять timestamp; условие актуальности проверять там, где пользователь редактирует увиденную старую запись. Для альтернативных тестовых/служебных путей не оставлять молчаливый обход проверки.

**Тест PostgreSQL:** две независимые Session одновременно читают версию X. A меняет цену и сохраняет X→Y; B меняет описание с X и получает 409; цена A сохранена, описание B не применено. То же с двумя галереями, а также с деактивацией и устаревшей edit-формой. Две успешные последовательные операции обязаны выдавать строго возрастающий timestamp.

## №5 — Product.updated_at обновляется при каждом реальном изменении

**Код:** `backend/app/services/product_admin_service.py`, `backend/app/services/product_image_service.py` и соответствующие endpoints.

Сделать одну маленькую сервисную функцию `touch_product(db: Session, product: Product) -> None`, вызываемую **один раз в конце фактически изменяющей операции**, внутри уже захваченной Product row lock.

Алгоритм без DDL:

```python
from datetime import UTC, datetime, timedelta

old = product.updated_at.astimezone(UTC)
now = datetime.now(UTC)
product.updated_at = max(now, old + timedelta(microseconds=1))
db.flush()
```

Если существующая дата `None` для нестандартного тестового экземпляра, обрабатывать отдельно, но в production `NOT NULL` уже есть. **Не использовать `datetime.now()` без монотонной границы.**

Вызовы:

- фактический PATCH полей/характеристик;
- полный edit №2 (ровно одно обновление);
- отдельный image upload/delete/reorder (при изменении);
- деактивация/реактивация;
- иные административные обновления Product.

Не обновлять дату на GET, на no-op PATCH, no-op reorder, повторную деактивацию. Не менять `listed_at` или `created_at`. Backend тестировать точным строгим неравенством `second_updated_at > first_updated_at`, а не `>=`. Сохранение UTC и микросекунд при выдаче API обязательно.

## №6 — Конкурентное редактирование отзывов администраторами

**Код:** `frontend/src/components/admin/ReviewEditor.tsx`, `backend/app/schemas/admin_reviews.py`, `backend/app/services/review_admin_service.py`, `backend/app/services/social_service.py`, `backend/app/api/admin/reviews.py`.

Сейчас `ReviewEditor` при update всегда передаёт `is_published`, `store_reply` и для admin-authored контент, даже когда они не менялись. Сервис уже использует Pydantic `model_fields_set`. Следовательно:

1. В `ReviewEditor.submit()` строить `AdminReviewUpdate` **только из отличающихся от initial полей**. Неизменённые ключи вообще не включать. Пустая строка store reply намеренно превращается в `null` только если пользователь действительно очистил существующий reply. `displayed_at` отправлять только при изменении date/time.
2. Добавить в `AdminReviewUpdate` (Pydantic, не ORM) обязательный `expected_updated_at: datetime`. Для отсутствующего ожидаемого значения — 422. Не применять его как поле `Review`.
3. В `review_admin_service.update_review` сначала `select(Review).where(Review.id==id).with_for_update()` с существующими `joinedload` или отдельной предзагрузкой; проверить актуальное `Review.updated_at` до любых `setattr`. При конфликте → `ConflictError`, HTTP 409, запись не изменяется.
4. После реального обновления — строго монотонный timestamp по формуле №5 (для Review), сохранение журнала событий и имеющихся ограничений прав. Аналогичный bump использовать в `social_service.update_review()` покупателя, иначе изменение покупательского отзыва не всегда будет обнаруживаться конкурентным админским редактированием.
5. Для customer-owned review запрет `author_name`,`rating`,`body` со стороны администратора **сохранить**. Admin может менять только разрешённые поля (publication, store reply, displayed date); новые поля для обхода этого правила запрещены.
6. При 409 модалка открыта, изменения и валидационные ошибки остаются. Не делать автоматическое принудительное сохранение. При отсутствии изменённых полей не отправлять PATCH.

**Тесты:** две модалки открыли исходную версию; A меняет reply, B меняет publication → A успешен, B 409, reply и publication не теряются. Отдельно проверить отсутствие несвязанных полей в PATCH и неизменность customer review при неразрешённом редактировании.

## №8 — Черновик конфигуратора переживает login/register и reload

**Код:** `frontend/src/stores/builderStore.ts`, `frontend/src/stores/accountStore.ts`, `frontend/src/App.tsx`, `frontend/src/components/AuthModal.tsx`, `frontend/src/pages/BuilderPage.tsx`.

В `builderStore.ts` добавить Zustand `persist` + `createJSONStorage(() => sessionStorage)`, с явными `partialize`, `version`, `migrate`/`merge` и валидацией сохранённых значений. **Не** переносить в `localStorage`, не хранить пароли, access/refresh tokens и проверку совместимости.

Сохраняемый срез: `{ selections, editingBuildId, draftOwnerAccountId }`. Для `selections` сохранять минимум `slot`, product `id` и необходимые для отображения в том же табе поля; допустимо сохранять подтверждённые server DTO для товаров, но после hydrate считать их **устаревшими**, и перед покупкой всегда повторять серверную совместимость/актуальные данные. Вся логика `verification`, `pendingAttemptId`, `conflicts` после восстановления — пустая. В `persist.merge` не перезаписывать функции Zustand.

**Изоляция владельца:**

- Гость создаёт сборку → `draftOwnerAccountId=null` → успешный login и reload → восстановить выбор, назначив текущего user id как владельца черновика без отправки каких-либо данных другим аккаунтам.
- Авторизованный A создаёт черновик → logout → очистить приватные части через существующий `AppStateEffects`/`startNewBuild()` и persisted storage; повторный login B не получает сборку A.
- После обновления страницы сначала дождаться `accountStore.restore()`: до определения владельца не отображать приватный persist-черновик как принадлежащий случайному вошедшему аккаунту. Если владельцы различаются → сбросить; если совпадают → восстановить.
- Если `editingBuildId` относится к иному аккаунту или сохранённая сборка удалена — сбросить идентификатор редактирования, сохранив допустимый гостевой draft только в рамках текущего владельца.

**Важная тонкость:** `AuthModal.tsx` после login/register вызывает `reloadAfterAuthChange()`; **этот механизм оставить**. Исправлять сохранение именно на уровне Zustand, не отказываться ради него от существующего reload/session cache договора.

**Тесты:** гость выбрал 3 детали → login/reload → 3 детали сохранены, `verification=null`; A→logout→B — приватного draft A нет; повреждённый JSON/устаревшая версия storage не ломают приложение; авторизация с неудачей ничего не теряет.

## №10 — Несохранённые изменения в остальных формах и модалках

**Код:** `frontend/src/pages/AccountPage.tsx`, `frontend/src/components/ReviewForm.tsx`, `frontend/src/components/admin/ReviewEditor.tsx`, `frontend/src/pages/admin/AdminUsersPage.tsx`, `frontend/src/pages/BuilderPage.tsx`, `frontend/src/pages/SavesPage.tsx`, `frontend/src/components/admin/AdminDialog.tsx`.

**Реализация:** создать переиспользуемый utility `frontend/src/utils/draftComparison.ts` для сравнения **нормализованного исходного и текущего значения**. Хук `useUnsavedChangesGuard` из №3 использовать для **страниц**, а для **модалок** — локальный `requestClose()` с подтверждением. Не ставить глобальный `beforeunload` всем модалкам, где нет сохранённого черновика.

Точная привязка:

- `AccountPage`: draft `{name,email}` сравнивать с `originalName/originalEmail`; поля пароля проверять отдельно, не сохранять в storage. На уход со страницы после редактирования профиля — предупреждение. После успешного `updateProfile()` обновить baseline; при ошибке не обновлять.
- `ReviewForm`: `initialReview`/первоначальная пустая форма — baseline. Для открытой формы предупреждать при крестике, Cancel, Escape, клике по backdrop, если `text`/`rating` фактически отличаются. Кнопка подтверждения «Закрыть без сохранения»; кнопка «Продолжить редактирование» возвращает форму.
- `ReviewEditor`: использовать `initial` state, сверять все редактируемые поля; `AdminDialog onClose` обязан ссылаться на обёртку `requestClose`, а не вызывать `onClose` напрямую; отдельную модалку удаления показывать поверх редактора без ошибки focus trap.
- `AdminUsersPage`: роль/статус/причина сравниваются с открытым `AdminUserOut`. `closeEdit` и все пути закрытия вызывают `requestClose`.
- `BuilderPage`: поля `saveName/saveDescription` сравнивать с оригиналом при открытии save-dialog; закрытие с несохранёнными изменениями требует подтверждения. Не считать сам факт изменения конфигурации черновиком **этой** текстовой модалки.
- `SavesPage`: уже существующее `confirmNew` оставить; также перед `openBuild(build)` проверять `countSelected(useBuilderStore.getState().selections)>0` и, когда новый build действительно заменяет текущий, показывать **тот же подтверждающий паттерн**. Отмена не должна запускать API или очищать store.

При `isPending` запрещать закрытие и двойную отправку; при cancel подтверждения черновик остаётся. Не блокировать без изменений и не показывать диалог после успешного save.

**Тесты:** каждая модалка: чистое закрытие без диалога, изменение→попытка закрытия→отмена→значения на месте, подтверждение→закрытие; неуспешный submit сохраняет draft; `SavesPage.openBuild` не затирает существующий выбор без подтверждения.

## №11 — Подтверждение удаления собственного отзыва

**Код:** `frontend/src/pages/ProductPage.tsx`, `frontend/src/components/ProductReviews.tsx`, `frontend/src/components/admin/DeleteConfirmationModal.tsx`.

Переиспользовать **уже существующий `DeleteConfirmationModal`** с возможностью корректного оформления для customer-facing экрана **без новой самостоятельной системы модалок**. Подтверждение не дублировать в `ProductReviews` и `ProductPage`: источник состояния один — `ProductPage`, где уже живёт DELETE mutation.

1. В `ProductPage` добавить `deleteReviewOpen: boolean`, `deleteGuardRef` и `deleteError`.
2. `onDeleteReview` из `ProductReviews` заменить с `() => deleteReview.mutate()` на `() => setDeleteReviewOpen(true)`.
3. Отрисовать один `DeleteConfirmationModal` с локализованным названием, предупреждением об необратимости и кнопками «Отмена»/«Удалить отзыв».
4. На confirm синхронно проверить `deleteGuardRef.current`; выставить `true`, вызвать `await deleteReview.mutateAsync()`. При успехе закрыть, вернуть данные через адресную инвалидацию №20, показать единственный Sonner success. При ошибке оставить окно открытым с error, без успеха; в `finally` снять ref.
5. На время pending выключить все способы закрытия и повторного confirm. При cancel/error не изменять `ownQuery.data` оптимистически.
6. Сохранить текущие права: обычный пользователь может удалить только свой отзыв; admin reviewer workflow не менять.

**Тесты:** click Delete не делает HTTP DELETE; Cancel не делает DELETE; Confirm делает ровно один; два быстрых confirm не отправляют два; 500 оставляет окно и отзыв, повторение возможно; success закрывает окно и обновляет список/рейтинг.


## №12 — Фотография исторического заказа не удаляется вместе с галереей товара

**Код:** `backend/app/services/product_image_service.py`, `backend/app/services/cart_service.py`, `backend/app/models/cart_order.py` (**только чтение модели**, без её изменения), `backend/tests/test_product_images.py`, `backend/tests/test_cart.py`.

В `product_image_service._shared_managed_url(db,url,image_id)` сейчас проверяются только другие `ProductImage`. Но `OrderItem.image_url_snapshot` может ссылаться на тот же управляемый файл.

**Реализация:**

1. Расширить `_shared_managed_url` проверкой двух источников: `ProductImage.image_url` другого image_id **и** `OrderItem.image_url_snapshot`. Использовать существующие импортированные ORM-модели, `select(func.count())` либо `select(...).limit(1)`. Не менять OrderItem.
2. Сравнение URL выполнять для **одного и того же фактического файла**, используя уже существующие `MEDIA_URL_PREFIX`, `LEGACY_MEDIA_URL_PREFIX`, `_managed_filename`. Построить два допустимых строковых значения URL (`/api/v1/media/products/<filename>` и `/media/products/<filename>`); оба формата проверять в `OrderItem.image_url_snapshot.in_(candidates)`. Не сравнивать сырые URL только по строке входного значения — старые заказы могли хранить legacy-вариант.
3. Если любая ссылка существует, `queue_managed_file_deletion()` **не вызывать**. Удалять только строку ProductImage; управляемый файл остаётся на диске для истории заказов.
4. Если никаких ссылок ни в одной таблице нет, оставить существующую очередь удаления **после внешнего commit**. Ручной немедленный `unlink()` запрещён.
5. В `checkout_demo` и `buy_product_demo` сформировать `image_url_snapshot` из реально выбранной обложки, а физические операции галереи синхронизировать с созданием snapshots через блокировку Product из №23/№16. Иначе заказ может ссылаться на файл, удалённый в параллельной транзакции до записи OrderItem.
6. Для внешних URL/placeholder не выполнять managed-file deletion. Для сломанного старого снимка использовать существующий frontend fallback, но не удалять или переписывать историю.

**Тесты на реальном media_root в `.agent/tmp`:** заказ создан с обложкой X; удалить X из галереи; `ProductImage` отсутствует, `OrderItem.image_url_snapshot` неизменен, `GET /api/v1/media/products/<filename>` по-прежнему отдаёт файл. Повторить с legacy URL. Для неиспользуемой фотографии после успешного commit файл удаляется; при rollback остаётся. Заказы с двумя ссылками на одну фотографию не должны приводить к удалению.

## №13 — User.updated_at фактически отражает изменения аккаунта

**Код:** `backend/app/api/auth.py`, `backend/app/services/auth_service.py`, `backend/app/services/user_admin_service.py`; существующую `backend/app/models/user.py` **не менять**.

**Реализация:**

1. Добавить сервисный helper `touch_user(db,user)`, аналогичный №5: `user.updated_at = max(datetime.now(UTC), user.updated_at.astimezone(UTC)+timedelta(microseconds=1))` и `db.flush()` внутри текущей Session. Не создавать новых полей/миграций.
2. `auth.py::update_profile`: после `model_fields_set` и проверки различий с исходными значениями обновлять `updated_at` **только если реально поменялись** `display_name`, `email`, `username` или `avatar_url`. Не bump при повторном PATCH с теми же значениями. Сохранить обработку дубликатов/email 409.
3. `auth_service.change_password`: после подтверждённой смены пароля bump timestamp. Сохранить существующий отзыв сессий; не изменять механизм cookie/access token.
4. `user_admin_service.update_user`: при изменении роли, статуса, причины блокировки bump. Сохранить ограничения owner/admin, запрет самоуправления и логирование.
5. При регистрации первоначальные timestamps из `server_default` остаются прежними; отдельный update после insert не нужен.
6. Нельзя считать вход пользователя, refresh токена или чтение GET /me изменением профиля; они не должны менять User.updated_at.

**Тесты:** последовательное изменение display_name, email, password и admin status выдаёт строго увеличивающееся `updated_at`; повторное сохранение тех же данных дату не меняет; отказанный 409/403 не меняет дату; `GET /auth/me` даты не обновляет.

## №14 — Сохранённая сборка открывается с неактивными комплектующими

**Код:** `backend/app/api/builds.py`, `backend/app/services/build_service.py`, `backend/app/services/catalog.py`, `backend/app/schemas/build.py`, `frontend/src/pages/SavesPage.tsx`, `frontend/src/api/catalogAdapter.ts`, `frontend/src/data/product.ts`, `frontend/src/components/BuilderComponentRow.tsx`, `frontend/src/stores/builderStore.ts`.

**Нынешний дефект:** `SavesPage.openBuild()` перебирает `build.items` и `Promise.all(getProductApiV1ProductsSlugGet(item.product_slug))`. Публичный `catalog._base_stmt()` содержит `Product.is_active.is_(True)`. Один деактивированный компонент → 404 → вся сборка не открывается.

**Backend endpoint:** добавить строго owner-scoped `GET /api/v1/builds/{build_id}/editor`, response — новый Pydantic DTO, не ORM:

```json
{
  "build_id": 42,
  "items": [
    {
      "slot": "gpu",
      "product": { "...": "полный ProductDetailOut, включая is_active=false" }
    }
  ]
}
```

**Алгоритм:**

1. Сначала вызвать существующий `build_service.get_build(db,build_id,current_user.id)` / `_owned()`. Чужая сборка → **404**, отсутствие авторизации → 401. Нельзя сначала запросить произвольные товары по чужому build ID, а потом проверить владельца.
2. Собрать `SavedBuildItem.product_id` только из найденной owned-сборки.
3. Загрузить Product по ID **без публичного `is_active=True`**, с теми же `joinedload`/`selectinload` category, manufacturer, images, характеристиками, что нужны `ProductDetailOut`. Переиспользовать сериализацию каталога, не переписывать её на frontend и не создавать новую ORM-модель.
4. Разрешить `is_active=false` **только в контексте этого защищённого owner-scoped endpoint**. Обычные `/products`, `/products/{slug}` и поиск по-прежнему не раскрывают деактивированные продукты.
5. Не присваивать редактору `verification=compatible`: восстановленная конфигурация всегда требует новой проверки.
6. Не трогать `build_service.validate_items()`/`cart_service._build_snapshot()` ради разрешения покупок неактивных частей. **Открывать для исправления — да; покупать — нет**.

**Frontend:**

- В `SavesPage.openBuild` полностью убрать `Promise.all` запросов публичных slugs; выполнить **один** `getBuildEditor...` из Orval. Если запрос завершился с ошибкой, не трогать Zustand store и показать ошибку.
- В `Product` frontend-интерфейс добавить `isActive: boolean` как свойство **только TypeScript DTO**, маппить из `ProductDetailOut.is_active` в `productFromDetail`; для summary — аналогично из `ProductSummaryOut.is_active`. Не добавлять поле в БД.
- `BuilderComponentRow` показывает выбранный неактивный товар с его именем/ценой и заметной меткой «Неактивен»; кнопка **«Заменить»** доступна. Не отбрасывать товар молча из `selections`.
- Когда пользователь заменяет этот компонент, другие слоты остаются прежними; результат проверки совместимости обнулён. Обычное сохранение после замены должно работать по существующему API и правилам.
- Одновременно с №10 запрашивать подтверждение, если `openBuild()` заменит текущий несохранённый черновик.
- После завершения HTTP перед `openSavedBuild` проверить `isCurrentSession(capturedSession)` и что этот `openBuild` всё ещё последний актуальный запрос. Чужой/старый ответ не должен перезаписать сборку.

**Тесты:** создать сборку из 8 деталей, деактивировать GPU; `GET /products/gpu-slug` → 404; `GET /builds/{id}/editor` владельцем → 200 с `is_active=false`; другим аккаунтом → 404; открытие UI показывает 8 позиций и «Неактивен», замена GPU сохраняет остальные 7, `verification=null`; невозможность добавить старую конфигурацию в корзину сохраняется.

## №15 — Неактивный товар в корзине: настоящая цена + явная недоступность

**Код:** `backend/app/api/cart.py::_cart_to_out`, `backend/app/schemas/cart.py`, `frontend/src/api/cartAdapter.ts`, `frontend/src/stores/cartStore.ts` (**интерфейсы**, не менять локальную устаревшую бизнес-логику), `frontend/src/components/ProductCartItem.tsx`, `frontend/src/pages/CartPage.tsx`, `frontend/src/components/OrderSummary.tsx`.

**Нынешний дефект:** `_cart_to_out()` устанавливает `price=0` и `info=None`, если Product существует, но `is_active=false`.

**Обязательное поведение:**

- Неактивный **существующий** товар отображается с **текущей настоящей ценой из `Product.price`**, корректным именем, обложкой, характеристиками, количеством.
- В строке присутствует метка **«Неактивен»**, не заменяемая «Нет в наличии».
- Строка остаётся в корзине и может быть удалена; добавить/увеличить недоступный товар запрещено.
- **Checkout заблокирован**, пока в корзине есть неактивная позиция.
- Subtotal отражает **сумму настоящих отображаемых цен**, а не искусственный ноль. Не выдавать его за сумму разрешённого к оплате заказа: кнопка заблокирована и причина указана.

**Контракт:** в `CartItemOut` добавить обычные Pydantic DTO-поля `is_available: bool` и `unavailable_reason: Literal['inactive','insufficient_stock','missing','invalid_build']|None`; для `product` использовать типизированную минимальную схему `CartProductInfo` с `is_active`, `stock_quantity` и имеющимися `name,slug,category,specs,short_characteristics,price,cover_image_url`. Поскольку это response DTO, схема БД не меняется. При необходимости значения сериализуются строкой `Decimal`, как текущие Orval-money поля.

**Backend:**

1. В `_cart_to_out` для `product is not None` **без проверки active на этапе сериализации** вычислить `price=product.price`, заполнить `info`, `is_available=product.is_active and product.stock_quantity >= item.quantity`.
2. Если товар неактивен — `reason='inactive'`; если активен, но остаток недостаточен — `reason='insufficient_stock'`. Если физическая запись отсутствует (защитный путь) — `reason='missing'`, без выдуманной цены; 0 допустим только как явно недоступная fallback-строка при действительно отсутствующей записи, а не для обычной деактивации.
3. `subtotal` и `line_total` считать `Decimal`, не через float. Для неактивного существующего товара включить его реальную цену в отображаемую сумму.
4. `checkout_demo()` сохраняет строгую валидацию `_product()` и должен отклонять заказ, где присутствует inactive/missing/insufficient stock — без удаления корзины.

**Frontend:** `cartAdapter.cartItems()` переносит `is_available`, `unavailable_reason`, `stock_quantity` в frontend `RegularCartItem`; `ProductCartItem` рисует локализованную метку и отключает плюс для inactive, оставляя кнопку удаления; `CartPage` вычисляет `hasUnavailable = cart.data.items.some(x=>!x.is_available)` и передаёт `disabledReason/checkoutDisabled` в `OrderSummary`; `OrderSummary` дополнительно отключает checkout и показывает причину. Нельзя просто серым цветом нарисовать метку при по-прежнему активной кнопке заказа.

**Тесты:** товар за 4500 ₽ добавлен, затем деактивирован: GET cart выдаёт `unit_price=4500`, имя/картинка на месте, `is_available=false`, `reason=inactive`, subtotal включает 4500; UI показывает метку и блокирует checkout; DELETE строки успешен; прямой POST checkout возвращает 409 и оставляет корзину целой.

## №16 — Цена сборки не меняется незаметно при checkout

**Код:** `backend/app/api/cart.py::_cart_to_out`, `backend/app/services/cart_service.py::checkout_demo`, `backend/app/schemas/cart.py`, `frontend/src/pages/CartPage.tsx`, `frontend/src/api/useServerCart.ts`, `frontend/src/api/cartAdapter.ts`, `frontend/src/components/BuildCartCard.tsx`, `frontend/src/components/OrderSummary.tsx`.

**Нынешний дефект:** GET cart для `custom_build` читает `build_snapshot.total_price`, а checkout рассчитывает `_build_snapshot()` по **актуальным** `Product.price`. Пользователь видит сумму X, заказ создаётся по Y.

**Решение без новой таблицы quote:**

### 16.1. Единый read-only расчёт цены

Добавить в `cart_service.py` функцию уровня сервиса `calculate_cart_display(db, cart)` или `price_cart_lines(...)`, переиспользуемую `_cart_to_out` и `checkout_demo`. Нельзя поддерживать две разные независимые формулы. Функция:

- Для product: `Product.price * quantity` из реальной строки.
- Для custom_build: получить IDs из `CartItem.build_snapshot.components` через уже существующую `_selections(snapshot)`; **не заменять** их текущим состоянием SavedBuild, иначе ранее добавленная в корзину сборка незаметно изменит комплектацию.
- Один batch `select(Product).where(Product.id.in_(ids))`, без N+1 запросов по каждой комплектующей.
- Вычислять `unit_price=sum(Product.price for each component)` через `Decimal`; `line_total=unit_price*quantity`.
- Проверить `Product.is_active` и достаточный stock для `item.quantity` по каждому компоненту. Если хотя бы один неактивен/недоступен, позиция `is_available=false`, причина `invalid_build` либо отдельный точный код; **GET cart не падает целиком**, пользователь видит строку с именем из сохранённого snapshot и причину невозможности заказа.
- Для отображения состав сборки сохраняет свои captured names, но цены в UI берутся из текущих продуктов. Если нужны актуальные цены компонентов внутри раскрываемой карточки — подставлять из того же batch-расчёта; `build_snapshot` в БД не переписывать от GET-запроса.
- Если snapshot malformed, пометить позицию недоступной и не создавать цену из воздуха. Не подменять состав другим SavedBuild.

### 16.2. Checkout сверяет показанную сумму

Изменить `POST /api/v1/cart/checkout`: принимать Pydantic `CheckoutRequest { expected_total: Decimal }`, с валидацией `ge=0`, максимум 2 десятичных знака, конечное значение. В frontend передавать **строку** `cart.data.subtotal` из последнего успешного GET, не `Number(...).toFixed(2)`.

В `checkout_demo(db,user,expected_total)`:

1. Заблокировать Cart `SELECT ... FOR UPDATE`, затем CartItem (как уже сделано).
2. Собрать все уникальные `Product.id` из отдельных товаров и компонентов сборок; получить блокировки **в стабильном порядке по возрастанию Product.id** (`ORDER BY Product.id FOR UPDATE`). Это синхронизирует checkout с изменением цен и изображений администраторами и не допускает изменения цены между сравнением и commit. Не использовать произвольный порядок блокировок.
3. Проверить активность, остатки и утверждённые правила совместимости сборки; при проблеме вернуть 409 до INSERT Order. Никаких частично купленных строк.
4. Рассчитать все цены тем же правилом, что в `GET cart`, через Decimal. Проверить `actual_total == expected_total` в точности с 2 знаками.
5. При несовпадении `raise ConflictError('Cart price changed; refresh and confirm')`; HTTP 409, **не создавать Order, не очищать Cart**, не показывать success toast.
6. При совпадении создать Order и OrderItem snapshots с **этими же рассчитанными ценами**, сделать flush и очистить корзину внутри одной транзакции. Сохранить текущие журнал событий и защиту от повторного checkout через блокировку корзины.

**Важно:** сравнение `expected_total` защищает **общую сумму**, но при взаимно компенсирующихся изменениях двух позиций одинаковый total не доказывает неизменность каждой цены. Поэтому дополнительно передавать `expected_lines: [{cart_item_id,quantity,unit_price}]` в `CheckoutRequest` и под row locks сравнивать ID/quantity/price каждого line. Удалённая/добавленная строка тоже даёт 409. Иначе можно принять иной состав корзины с той же суммой. Сортировать expected_lines по item ID для детерминизма. Это обычный Pydantic request, без нового столбца БД.

**Frontend при 409:** `checkout.mutateAsync({ expected_total: cart.data.subtotal, expected_lines: ... })`, локально сохранить клиентскую сессию для проверки ответа. При конфликте **не** вызывать `OrderSuccessModal`, инвалидировать **только** ключ корзины и отобразить сообщение «Цена или состав корзины изменились. Проверьте обновлённые данные и подтвердите заказ снова». Повторная кнопка работает с **новой** загруженной котировкой, не автоматически по старой. Пока refetch не закончился, кнопку оставить выключенной.

**Тесты:** добавили сборку за 100000; админ поменял цену GPU до 105000; GET cart показывает 105000, checkout со старым expected_total+lines → 409, заказов 0, корзина прежняя; checkout с новыми данными → Order за 105000. Также: две компенсирующиеся цены, итог одинаковый → 409 по expected_lines; новый/удалённый item с той же итоговой ценой → 409; два параллельных checkout → ровно один Order; неактивный компонент → 409 без заказа.

## №17 — Отложенный ответ селектора не должен заменить выбранный товар после закрытия/нового выбора

**Код:** `frontend/src/components/BuilderProductSelector.tsx`.

**Дефект:** `handleSelect` делает `await getProductApiV1ProductsSlugGet(product.slug)`, затем всегда `setProduct(category, productFromDetail(detail)); onClose()`. Ответ A может прийти после ответа B или уже после закрытия.

**Реализация:**

1. Добавить `useRef(0)` — `requestSequenceRef`, `useRef(true)` — `mountedRef`/`openRef`, `useRef(false)` — `submitLockRef` при необходимости. При каждом выборе увеличить `requestSequenceRef.current`; запомнить `requestId`.
2. В `handleSelect(product)`: сбросить локальную ошибку, установить `selectingProductId`; выполнить запрос деталей. После await **до** `setProduct` проверить `openRef.current && requestId===requestSequenceRef.current` и что active `category` совпадает с исходной. Если нет — просто выйти, без toast и `setProduct`.
3. Каждый путь закрытия (крестик, Escape, backdrop, Cancel) вызывает единый `requestClose()`: `openRef.current=false; requestSequenceRef.current++; onClose()`. На unmount в cleanup тоже инкрементировать sequence / пометить false.
4. `catch` показывает ошибку только если `requestId` всё ещё актуален и модалка открыта. `finally` снимает pending только у последнего запроса.
5. Если generated API принимает `RequestInit`/`signal`, дополнительно передавать `AbortController.signal` и отменять предыдущий GET. **Но проверка sequence остаётся обязательной:** abort не гарантирует, что поздний resolved promise не обработается.
6. Не обнулять уже выбранный слот, пока новые детали не загрузились успешно. Не считать summary-доказательство совместимости: использовать full detail, как сейчас.

**Тесты:** клик A, затем B, ответ B первым, A последним → выбран только B; клик A и закрытие до ответа → slot не изменён; ошибка A после выбора B не показывает ошибку B; двойной клик по одному товару не создаёт дубль действий.

## №18 — Одно нажатие «Добавить сохранённую сборку» = один запрос

**Код:** `frontend/src/pages/SavesPage.tsx`, компонент `SavedBuildCard` и `SavesContent`.

**Решение:**

- В `SavesContent` добавить `const inFlightAddIdsRef = useRef(new Set<number>())` и `const [inFlightAddIds,setInFlightAddIds] = useState<ReadonlySet<number>>(new Set())` для отображения.
- `addToCart(build)`: **синхронно** до первого await проверить `inFlightAddIdsRef.current.has(build.id)`; если true — return. Иначе сразу добавить ID в ref, обновить отображаемый Set, вызвать **один** `await addBuild.mutateAsync(build.id)`. В finally удалить ID из ref и state только если component mounted и сессия всё ещё та же; ошибки уже обрабатываются mutation callbacks.
- Проп `pending: boolean` в `SavedBuildCard`. `disabled={conflict || unknown || pending}`. Дополнительный pending не должен превращать карточку в skeleton без причины.
- Отдельные сборки с разными ID могут обрабатываться независимо; одна и та же — только один запрос одновременно.
- Не пытаться исправить проблему изменением серверной семантики объединения одинаковых товаров в CartItem: на сервере она правильная.

**Тест:** два синхронных click на карточку одной сборки → один POST, увеличение количества ровно на 1; кнопка отключена во время запроса; 500 → unlock и повторная попытка допустима; другая сборка не блокируется.

## №19 — Не закрывать удаление сборки при ошибке; запрет повторного DELETE

**Код:** `frontend/src/pages/SavesPage.tsx`.

**Нынешний дефект:**

```ts
try { await deleteBuild.mutateAsync(pendingDelete.id) }
catch { /* ignored */ }
setPendingDelete(null)
```

Окно закрывается **в любом случае**, хотя сервер мог ничего не удалить.

**Реализация:**

1. Добавить `deleteInFlightRef=useRef(false)`, `deleteError` и использовать `deleteBuild.isPending`.
2. `confirmDelete`: если нет target или `deleteInFlightRef.current` — return. Захватить `targetId`/сессию, установить ref=true, `setDeleteError(null)`. `try { await deleteBuild.mutateAsync(id); if current session setPendingDelete(null) } catch(error) { if current session setDeleteError(adminErrorText(error) или локализованный текст) } finally { ref=false }`.
3. Кнопка подтверждения, отмена, backdrop и Escape должны проверять `deleteInFlightRef.current || deleteBuild.isPending` и **не закрывать** окно при активном запросе.
4. При неуспехе показывать `role="alert"` **внутри** подтверждения, не только общий toast. Сохранять target для повтора.
5. Удалённая сборка исчезает из списка только после подтверждённого success + адресного обновления списка. Не делать optimistic removal, если нет rollback стратегии.
6. Использовать текущий стиль подтверждения SavesPage; можно переиспользовать визуальные элементы `DeleteConfirmationModal`, но не менять раскладку карточек. Сохранить focus management.

**Тесты:** DELETE 500 → окно остаётся, видна ошибка; повторная кнопка доступна после ошибки; двойной confirm → один DELETE; Escape/backdrop во время pending не закрывают; успешный DELETE закрывает и обновляет список.

## №20 — Точечная инвалидация TanStack Query вместо глобального refetch

**Код:** `frontend/src/pages/ProductPage.tsx`, `frontend/src/pages/BuilderPage.tsx`, `frontend/src/pages/SavesPage.tsx`, `frontend/src/api/useServerCart.ts`, `frontend/src/admin/queryInvalidation.ts`, `frontend/src/api/queryClient.ts`.

**Найденное:** в трёх указанных страницах есть `client.invalidateQueries()` **без filters**, а в админке уже существует хорошая утилита `invalidatePath(queryClient,base)` с учётом Orval `queryKey` вида `['/api/v1/path',params]`. Помимо generated keys есть ручные: `['product-reviews',productId,sort]`, `['my-review',productId]`, `['favorite',productId]`.

**Реализация:** создать `frontend/src/api/queryInvalidation.ts` (или расширить существующий `frontend/src/admin/queryInvalidation.ts`, без дублирующих несовместимых схем) с именованными функциями:

```ts
invalidateCart(client)                    // GET /api/v1/cart
invalidateOrders(client)                  // GET /api/v1/cart/orders
invalidateSavedBuilds(client)             // /api/v1/builds, их detail/compatibility
invalidateProductReviews(client,id)       // ['product-reviews',id,...], ['my-review',id]
invalidateFavorite(client,id)             // ['favorite',id], favorites list/filter/stats
invalidatePublicProductRating(client,id)  // product detail, relevant lists/suggestions
```

Для generated Orval keys использовать **фактически сгенерированные** `getGetCartApiV1CartGetQueryKey()` и другие имеющиеся key builders; для динамического пути — существующий `invalidatePath`. Не выдумывать несуществующий ключ `['/api/v1/products', id]` для URL с ID внутри строки.

**Точные места замены:**

- `ProductPage.refresh=()=>client.invalidateQueries()` удалить. После review mutation инвалидировать собственный отзыв `['my-review',product.id]`, review pages `['product-reviews',product.id,...]`, связанные рейтинги деталей/списка и профильное число отзывов; **не** инвалидировать cart/orders/session без связи.
- Favorite mutation инвалидирует `['favorite',product.id]`, собственный favorites список/фильтры/счётчик; не инвалидирует reviews.
- `BuilderPage.addBuild.onSuccess` инвалидирует только корзину и затронутые saved-build data при необходимости. Не трогать весь каталог.
- `BuilderPage.saveMutation.onSettled` заменить на **успешный** `onSuccess` с адресной инвалидацией saved builds/конкретного detail. При ошибке никакого глобального refetch. Сохранить существующие success/error Sonner и session guards.
- `SavesPage.addBuild.onSuccess` → корзина; `SavesPage.deleteBuild.onSuccess` → saved builds и связанный cache detail; не все запросы.
- `ProductPage.buy` после подтверждённой покупки → связанные orders/cart и данные, от которых зависит право написать отзыв; не глобальный invalidation.

**Важный договор:** в `useServerCart` успешная мутация **ждёт** завершения необходимой инвалидации корзины, пока control остаётся pending. Это поведение не сломать. Нельзя заменить awaited invalidation на fire-and-forget, если пользователь увидит старую корзину с разблокированной кнопкой.

**Тесты:** spy `QueryClient.invalidateQueries`, после каждой мутации проверять конкретные query keys; public catalog не рефетчится при save build; review update обновляет infinite review query и own review; неудачный save не отменяет независимые запросы; session change не обновляет чужой приватный кэш.

## №21 — Варианты поисковой выдачи должны использовать SPA-навигацию

**Код:** `frontend/src/components/SearchDropdown.tsx`, `frontend/src/components/SearchDropdown.test.tsx`.

Заменить оба `<a href>` для:

- ссылки «Все результаты» `/catalog?q=${encodeURIComponent(searchQuery)}`;
- ссылки результата `/products/${product.slug}`;

на `<Link to="...">` из `react-router`, **без** изменения CSS-классов, `onClick={closeSearch}`, URL-encoding, фокуса и keyboard flow. `Header.tsx` уже использует `useNavigate` для Enter; это поведение сохранить.

**Не использовать** `window.location.assign`, `window.location.href` или `location.reload` для внутренних переходов.

**Тесты:** клик по результату меняет route, но не размонтирует всё приложение; текущий Zustand builder draft сохраняется, модалка поиска закрывается; поиск Enter и «Все результаты» дают корректный URL. Это исправление не должно вмешиваться в утверждённый auth reload.

## №22 — Количество продукта не может превышать складской остаток

**Код:** `frontend/src/components/ProductInfo.tsx`, `frontend/src/pages/ProductPage.tsx`, `frontend/src/components/ProductCartItem.tsx`, `frontend/src/api/cartAdapter.ts`, backend DTO №15.

**Реализация:**

- `ProductInfo`: верхняя граница `product.stockQuantity`; `+` с `disabled={quantity >= product.stockQuantity}`. В `onQuantityChange` ограничивать `Math.min(Math.max(1,next),stockQuantity)` только при положительном запасе, а для нуля отключать покупку и сохранять display quantity=1, без отправки.
- Если stock товара снизился при refetch, `ProductPage` через effect приводить уже установленное quantity к действительному максимуму при `stock>0`; при stock=0 отключить add/buy. Не делать бесконечного эффекта при неизменном числе.
- `cartAdapter.cartItems`: переносить `stock_quantity` из CartProductInfo №15. `ProductCartItem`: `disabled={pending || !is_available || quantity>=stock_quantity}` для плюса; minus разрешён до 1, кроме mutation pending; remove всегда разрешён вне pending.
- В `CartPage` запрещать checkout при `quantity>stock_quantity` или другой `unavailable_reason`, но не уменьшать корзину автоматически: пользователь должен видеть, что ему нужно исправить.
- **Backend `_product()` в `cart_service.py` оставить авторитетной проверкой:** frontend никогда не заменяет проверку stock на сервере. Прямой POST/PATCH с количеством сверх запаса по-прежнему отклоняется.
- Для custom build количество ограничивается фактическими запасами **всех** комплектующих при серверной валидации. Не брать минимум из названий или snapshot без live DB.

**Тесты:** stock 2 → плюс выключен на 2; прямой API запрос quantity=3 → отказ; stock упал 2→1 с товаром quantity=2 в корзине → строка отмечена недоступной, checkout выключен, минус приводит к 1 и после успешного PATCH позиция снова доступна.

## №23 — Параллельные загрузки/удаления/reorder фотографий не конфликтуют по sort_order

**Код:** `backend/app/api/admin/products.py`, `backend/app/services/product_image_service.py`, `backend/app/services/product_admin_service.py`.

**Нынешний дефект:** `save_upload()` вызывает `_next_sort_order(product)` по текущему содержимому `product.images` и создаёт `ProductImage(sort_order=...)`. Два запроса могут прочитать одинаковый последний индекс до вставки. `uq_product_images_order` затем выбрасывает IntegrityError/500.

**Реализация:**

1. Создать функцию `lock_product_for_gallery(db,product_id) -> Product` в существующем сервисе. Её SQL: `select(Product).where(Product.id==product_id).with_for_update()`. **Блокировать родительскую строку, а не только существующие ProductImage**, потому что у пустой галереи нет дочерних строк для блокировки.
2. В endpoints **всех write-операций галереи** (`upload_image`, `delete_image`, `reorder_images` и новый `full edit` №2) до доступа к `product.images` вызвать `lock_product_for_gallery`, затем `db.refresh(product,['images'])` либо `selectinload(Product.images)` после блокировки. Не читать коллекцию до lock: кешированная SQLAlchemy relation может остаться устаревшей.
3. `save_upload`, `delete_image`, `reorder_images` вызываются с этим уже заблокированным Product; helper самого сервиса не должен создавать новую Session и не должен отпускать lock до внешнего commit.
4. `MAX_IMAGE_COUNT` проверять **после** lock, а не до него, иначе параллельные запросы пробьют ограничение.
5. Оставить существующий уникальный индекс `(product_id,sort_order)` и `reorder_images` с безопасным двухфазным положительным offset. Не ослаблять целостность ради прохождения тестов.
6. На успешную gallery-only mutation вызывать `touch_product()` из №5 до commit. На actual no-op reorder не bump.
7. При всё же возникшем `IntegrityError` переводить ожидаемый конфликт в контролируемый 409 после rollback/с корректным сервисным exception handling, но **не** использовать catch как единственную защиту гонки.
8. При полной edit-операции №2 использовать **тот же lock** и не брать его второй раз в другом порядке.

**Тест PostgreSQL:** два независимых соединения одновременно загружают по одной фотографии пустому товару → обе операции после сериализации успешны, у двух `ProductImage` разные `sort_order`, нет 500; одновременные upload/reorder/delete не создают дубликатов или дыр, итоговый список последовательный и правильный; достигнут лимит 10 → контролируемый отказ без лишних файлов на диске.

## №24 — Rate limiting login/register до дорогих операций хеширования

**Код:** `backend/app/api/auth.py`, `backend/app/core/config.py`, `backend/app/main.py` или узкая зависимость `backend/app/api/deps.py`, `backend/pyproject.toml`; допустим новый сервис `backend/app/services/auth_rate_limit.py` и добавление **Redis как внешнего процесса**, **без изменений PostgreSQL**.

**Принятый технический способ:** `redis-py` (`redis.Redis`), атомарный счётчик `INCR` + `EXPIRE` через **один Lua `EVAL`**, TTL как окно лимита. Python in-memory dict запрещён для многопроцессного production — ключи разных воркеров не общие.

**Точные правила по умолчанию (настройки через существующий Pydantic Settings, без DDL):**

- `POST /auth/login`: максимум **10 попыток/10 минут с одного IP**, и максимум **5 попыток/10 минут для одного нормализованного login identifier**; при успешном входе разрешено сбросить только identifier-счётчик, но не IP-ограничение.
- `POST /auth/register`: максимум **3 попытки/час с одного IP**. Не сбрасывать счётчик после успеха.
- При превышении: HTTP **429**, `Retry-After` в секундах до завершения окна, безопасный общий текст без раскрытия того, существует ли аккаунт.
- Проверять лимит **до** `auth_svc.authenticate()` (Argon2 verify) и до `auth_svc.register_user()` (Argon2 hash). Не создавать аккаунт, если лимит уже превышен.

**Redis алгоритм:**

```lua
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('TTL', KEYS[1])
return {count, ttl}
```

В Python key строить из фиксированного namespace, endpoint и **HMAC-SHA256** нормализованного IP/login с секретом из конфигурации, не сохранять plaintext email в Redis keys. В конфиг добавить `redis_url`/секрет ограничителя как **настройки приложения**, а не колонки БД; значения секретов только из `.env`, не hardcode. Redis локально доступен приложению через контролируемый адрес; не публиковать незащищённый Redis в Интернет. Для Windows/dev допускается локальный Redis контейнер или существующее окружение; пользователь не обязан оплачивать облачный Redis.

**IP:** использовать доверенный `request.client.host` с правильной настройкой trusted reverse proxy для production. Не доверять переданному посетителем `X-Forwarded-For` напрямую. Отсутствие валидного IP → единый ограниченный fallback bucket, а не unlimited. В документации развёртывания указать настройку доверенных proxy адресов.

**Недоступный Redis:** для login/register вернуть явный **503 Service Unavailable**, не обходить ограничитель молча (fail-closed). Не влиять на публичный каталог и уже выданные access tokens. Ошибку не выдавать за неверный пароль; логировать без email/пароля. Заведомо не секретные health/stats должны сохранять работоспособность.

**Тесты:** 10 допустимых login и 11-й 429 по IP, 5 допустимых по identifier и 6-й 429; точный `Retry-After`; TTL после истечения разблокирует; регистрация >3/час 429; два процесса/потока одновременно не пробивают лимит; Redis ошибка → 503, не 200; другой IP/identifier независим; счётчик не содержит plaintext email. Не заявлять, что это полноценно защищает от распределённых атак без ingress/WAF.

## №25 — Двойная отправка ReviewForm не выполняет второе действие

**Код:** `frontend/src/components/ReviewForm.tsx`, `frontend/src/pages/ProductPage.tsx`, `frontend/src/pages/ProductPage.reviews.test.tsx`.

`ReviewForm.submit()` сейчас ожидает `onSubmit` и сразу закрывает форму, но не защищён от двух синхронных кликов. `ReviewFormProps.onSubmit` возвращает `void | Promise<void>`.

**Реализация:**

1. `const submittingRef = useRef(false)`, `const [isSubmitting,setIsSubmitting] = useState(false)`.
2. В начале `submit(event)` после `preventDefault()` синхронно `if (submittingRef.current) return;` — **до** первого await. Валидацию выполнить до захвата lock, чтобы ошибка ввода не оставила форму заблокированной. После успешной валидации `submittingRef.current=true; setIsSubmitting(true)`.
3. `try { await Promise.resolve(onSubmit({author:name,rating,text:body})); onClose() } catch(error) { setError(текущая локализованная ошибка); НЕ закрывать форму } finally { submittingRef.current=false; setIsSubmitting(false) }`.
4. Submit, Cancel, close `X`, backdrop и Escape должны быть disabled/игнорироваться при `submittingRef.current`. Если пользователь набрал текст до отправки и затем получил 500, его текст/рейтинг сохраняются.
5. `ProductPage` продолжает использовать **`reviewMutation.mutateAsync(review)`**; не заменять на `mutate()`, иначе Promise перестанет сигнализировать об ошибке и ReviewForm закроется ложно успешно.
6. При успехе текущие toast и обновление отзывов дают одно подтверждение; не добавлять второй success toast в `ReviewForm`.
7. На сервере оставлять текущий UNIQUE `(user_id,product_id)` и проверку приобретения товара; не делать новую ORM-таблицу и не ослаблять purchase gating.

**Тесты:** два submit в одном render/tick → единственный вызов `onSubmit`; 500 → форма остаётся и текст цел; повтор после ошибки выполняется ровно один раз; успешная отправка закрывает только после resolved Promise; Cancel во время pending не сбрасывает форму.

## №26 — Проверка `ensure_option()` и упрощение ON CONFLICT без миграций

**Код:** `backend/app/services/spec_service.py::ensure_option`, `backend/tests/test_dimension_concurrency.py`, `backend/tests/test_characteristics_service.py`, `backend/tests/test_admin_contracts.py` при наличии SQL-assertions.

Текущий фрагмент:

```python
pg_insert(CharacteristicOption)
.values(characteristic_name_id=characteristic_id, value=value)
.on_conflict_do_nothing(
    index_elements=[
        CharacteristicOption.characteristic_name_id,
        func.lower(func.btrim(CharacteristicOption.value)),
    ]
)
.returning(CharacteristicOption.id)
```

**Что действительно проверено:** схема уже содержит два правила уникальности: старое для `(characteristic_name_id,value)` и функциональный уникальный индекс по `lower(btrim(value))`. В PostgreSQL `ON CONFLICT DO NOTHING` без conflict target действительно обрабатывает подходящие уникальные конфликты. **Однако точное совпадение строк также совпадает по `lower(btrim(...))`, поэтому сам по себе факт двух ограничений не доказывает, что текущий конкретный target пропустит реальный конфликт.** Не называть это подтверждённым IntegrityError без теста.

**Минимальный безопасный кодовый шаг:**

```python
statement = (
    pg_insert(CharacteristicOption)
    .values(characteristic_name_id=characteristic_id, value=value)
    .on_conflict_do_nothing()
    .returning(CharacteristicOption.id)
)
```

- Не изменять БД, unique constraints, functional index и миграции.
- Оставить `existing_id()` до insert и повторное чтение ID после `DO NOTHING`.
- Сохранить нормализацию `func.lower(func.btrim(...))`, которая обеспечивает привязку к одному каноническому option ID.
- Если после `DO NOTHING` повторное чтение не находит строку, сохранить контролируемую ошибку, а не возвращать `None`, фиктивный ID или создавать дубль.
- Обновить unit test, проверяющий SQL: у компилированного statement должен быть `ON CONFLICT DO NOTHING` **без `ON CONSTRAINT` и без `(...)` target**, `RETURNING id` остаётся.

**Регрессия с PostgreSQL:** две реальные транзакции одновременно вызывают `ensure_option` для одного значения; обе сходятся к единственному `CharacteristicOption.id`; case/outer-whitespace variants дают тот же ID; вставки иных значений дают разные IDs; constraint не удалён, дубликат не создан. Прогнать уже существующий тест `test_concurrent_dimension_creation_converges_on_one_option`. **Если воспроизвести реальную ошибку старой реализации не удалось — так и записать в итоговом отчёте; не приписывать тесту несуществующую доказательную силу.**

---

## 27. Карта файлов, где проверять интеграции между исправлениями

| Пара задач | Что обязательно проверить |
|---|---|
| №1 + №2 + №3 | Неуспешное сохранение сохраняет File-черновик и навигационный blocker, но не оставляет изменений на сервере |
| №2 + №4 + №5 + №23 | Полный save и legacy endpoints берут Product lock, сверяют precondition, не допускают конфликт sort_order и bump timestamp ровно один раз |
| №2 + №12 + №23 | Удаление обложки из gallery не уничтожает файл старого заказа; rollback оставляет прежние файлы |
| №3 + №10 | Предупреждение формы и предупреждение закрытия модалки не накладываются друг на друга с двумя окнами сразу |
| №6 + №10 | При 409 отзыв не перезаписывается, админский черновик и диалог остаются открыты |
| №8 + №14 | После login и открытия сохранённой сборки неактивная деталь видна, не становится автоматически verified или buyable |
| №8 + №17 | Поздний результат поиска не может восстановить старую деталь после закрытия/смены сессии |
| №10 + №14 | При открытии сохранённой сборки поверх несохранённого черновика требуется подтверждение; Cancel не трогает Zustand |
| №15 + №16 + №22 | Цена корректная, активность/stock корректны, прямой checkout не обходит disabled UI, expected_lines сравниваются в транзакции |
| №16 + №20 | После price conflict обновляется только корзина, не очищаются история заказа и чужие запросы |
| №18 + №19 + №20 | Двойные клики и ошибочные удаления не вызывают лишних мутаций/уведомлений/глобальных invalidation |
| №24 + auth | Ограничитель не ломает guest catalog, корректный вход и refresh cookie; rate limit действует до Argon2 |

## 28. Детальные проверки совместимости после миграции маршрутизатора

Поскольку №3 требует Data Router, обязательно проверить, что:

1. Начальная страница `/` работает с прежним Header/Footer.
2. `/admin/products`, `/admin/products/new`, `/admin/products/{id}/edit` проходят через существующий `AdminGate` с прежним набором ролей.
3. `/account`, `/account/orders`, `/account/reviews`, `/builds`, `/cart`, `/builder` не получают новый лишний Header.
4. `RouteScrollManager` сохраняет прокрутку/back navigation, а blocker не приводит к выполнению scroll эффекта до подтверждённого перехода.
5. `FullscreenErrorContext` и `RouteErrorBoundary` по-прежнему заменяют экран при настоящих page-level errors.
6. `AuthModalHost` и `Toaster` остаются единственными глобальными экземплярами; уведомления при SPA-навигации не исчезают и не дублируются.
7. Переключение RU/EN, dark/light темы и восстановление сессии не вызывают бесконечных rerender.
8. `BrowserRouter` нельзя оставить одновременно с `RouterProvider`: запрещено вложенное двойное дерево роутеров.
9. Существующие UI-тесты, использующие `MemoryRouter`, адаптировать к `createMemoryRouter` **только в тех тестах, которым действительно нужен useBlocker**. Не переписывать unrelated тесты ради формальной унификации.

## 29. Проверка API и фронтенд-контрактов

После реализации backend-изменений проверить новые/изменённые OpenAPI DTO:

1. `POST/PUT /admin/products/.../full` c `Form` + `UploadFile`; сериализация metadata из JSON-строки, повторение `files`.
2. `AdminProductDetailOut.updated_at` не теряет микросекунды и соответствует версии, с которой сравнивается следующий update.
3. `AdminReviewUpdate.expected_updated_at` и `AdminReviewOut.updated_at` согласованы.
4. `GET /builds/{id}/editor` owner-scoped и возвращает `ProductDetailOut.is_active=false` для доступного владельцу исторического состава.
5. `CartItemOut` всегда содержит `is_available`, `unavailable_reason`, корректную `unit_price` и актуальный stock для существующего Product.
6. `CheckoutRequest.expected_total`, `expected_lines` формируются в точности по текущему GET Cart и принимаются в POST checkout.
7. Публичный catalog остался активным-only; не появляются endpoints для чтения неактивных товаров без owner/admin scope.
8. Перегенерировать Orval по `frontend/orval.config.ts` стандартной командой; вручную generated-model не писать.
9. Если типизация Orval для multipart не позволяет корректно сериализовать файлы, исключение допускается **только** в маленькой `frontend/src/api/...` обёртке над текущим `apiFetch` + `FormData`, а не в новой транспортной архитектуре.
10. Все поля и сообщения UI имеют RU и EN-переводы; новые ErrorPage/status 409/429/503 не должны падать из-за неизвестного i18n-ключа.

## 30. Последовательность реализации — предпочтительная, без изоляции связанных ошибок

**Этап A: транзакции товара и изображения** — №5 → №23 → №12 → №4 → №2 → №1 → №3. На каждом промежуточном шаге существующие рабочие endpoints не должны терять целостность. В конце этапа проверить второй admin session, файловый rollback и предупреждение закрытия.

**Этап B: товарные/административные даты и отзывы** — №13 → №6 → №11 → №10 → №25. В конце: все пользовательские диалоги ведут себя предсказуемо, не теряют draft после 409/500.

**Этап C: корзина, наличие и цена** — №15 → №22 → №16. Вначале серверные DTO/проверки, затем frontend. Обязателен checkout test на **старую цену и изменившийся после просмотра состав**.

**Этап D: сборки и запросы** — №14 → №8 → №17 → №18 → №19 → №20 → №21. Не менять существующие правила совместимости и ограничение 5 сборок.

**Этап E: авторизация и словарь характеристик** — №24 → №26. Проверить деградацию внешнего Redis и реальную конкурентную вставку PostgreSQL. Никаких DDL.

## 31. Матрица итогового приёмочного аудита

Считать работу законченной только при наличии доказательств для **каждой** строки:

| ID | Приёмочный сценарий |
|---|---|
| 1 | Все gallery actions до Save изменяют только локальный draft, не БД |
| 2 | Один multipart save атомарно создаёт/обновляет товар + characteristics + gallery; ошибка не оставляет частичный товар |
| 3 | Create всегда предупреждает до успешного create; edit предупреждает только при реальном diff; Back/Forward/refresh защищены |
| 4 | Две конфликтующие admin edit-сессии не перезаписывают друг друга; stale write возвращает 409 |
| 5 | `Product.updated_at` строго увеличивается на реальном изменении и не увеличивается на no-op |
| 6 | Отзыв администратора не перезаписывает правки из другой сессии; обновляются только изменённые поля |
| 8 | Гостевой draft переживает login/reload, чужой приватный draft после смены аккаунта не доступен |
| 10 | Несохранённые данные других форм/модалок защищены при всех способах закрытия; чистые формы не тормозят UX |
| 11 | Удаление своего review требует подтверждения; 500 сохраняет модалку; двойной DELETE отсутствует |
| 12 | Изображение старого заказа продолжает открываться после удаления фотографии из ProductImage |
| 13 | `User.updated_at` обновляется при изменении профиля/пароля/admin status и не меняется на GET |
| 14 | Owned saved build с inactive компонентом открывается, показывает статус, позволяет замену и не разрешает незаконную покупку |
| 15 | Inactive Product в Cart показывает реальную текущую цену и метку; checkout заблокирован; удаление работает |
| 16 | Checkout не оформляет заказ на цену/строки, отличающиеся от подтверждённой корзины; 409 сохраняет корзину |
| 17 | Поздний ответ выбора продукта не меняет закрытую модалку или новый выбор |
| 18 | Двойное нажатие Add Saved Build создаёт один POST и увеличивает количество на 1 |
| 19 | Ошибка DELETE Saved Build не закрывает подтверждение, pending блокирует повторные действия |
| 20 | Никакой глобальной `invalidateQueries()` в затронутых потоках; обновляются только действительно связанные keys |
| 21 | SearchDropdown перемещается через `Link`, не вызывает полной перезагрузки приложения |
| 22 | UI ограничивает количество stock, backend оставляет авторитетную проверку и безопасно обрабатывает снижение остатка |
| 23 | Конкурентный upload/delete/reorder не нарушает `uq_product_images_order`, нет 500/потери файлов |
| 24 | Login/register возвращают 429 до Argon2 при превышении лимита; Redis failure не превращается в обход защиты |
| 25 | ReviewForm допускает только один pending submit; ошибка сохраняет введённые данные |
| 26 | `ensure_option` нормализует значения, не создаёт дубликатов, SQL и реальный PostgreSQL race test проходят; статус первоначальной гипотезы указан честно |

## 32. Финальный отчёт агента — строго обязательный

Агент должен закончить исполнение **не фразой «всё исправлено»**, а документируемым отчётом:

- Список 24 ID со статусом `fixed + tested`, `partially fixed`, `blocked` или `not reproduced` (для №26 разрешено `not reproduced` с выполненным защитным изменением).
- Для каждого ID перечислить **реальные** изменённые исходные файлы и регрессионные тесты.
- Привести результаты `npm run lint`, `npm run test:run`, `npm run build`, `uv run poe lint`, `uv run poe format-check`, `uv run poe typecheck`, `uv run poe test` с указанием, какая команда действительно запускалась.
- Для DB integration tests отдельно отметить, использовался ли **настоящий PostgreSQL** и две независимые Session; мок не засчитывать как доказательство конкурентной корректности.
- Подтвердить **отсутствие новых Alembic-файлов, новых ORM-моделей и DDL**.
- Подтвердить отсутствие Git-команд, соблюдение Windows PowerShell, отсутствие временных файлов вне проекта, cleanup только собственных PID.
- Явно сообщить, какие критерии не удалось подтвердить, без ложного заявления о выполнении.
- Не мерджить и не выполнять Git-операции в обход пользовательского запрета.

---

## 33. Проверенные источники и технические справочники

**Код репозитория на фиксированном коммите:**

- https://github.com/Addqd/configurable-pc-store/tree/1dcd370c1afa511e59c543c880da6425d0f2150f
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/frontend/src/pages/admin/AdminProductFormPage.tsx
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/backend/app/services/product_image_service.py
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/backend/app/services/cart_service.py
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/backend/app/api/cart.py
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/frontend/src/pages/SavesPage.tsx
- https://github.com/Addqd/configurable-pc-store/blob/1dcd370c1afa511e59c543c880da6425d0f2150f/backend/app/services/spec_service.py

**Проверенная документация API библиотек:**

- React Router modes: https://reactrouter.com/start/modes
- React Router `useBlocker`: https://reactrouter.com/api/hooks/useBlocker
- React Router `createBrowserRouter`: https://reactrouter.com/api/data-routers/createBrowserRouter
- React Router `useBeforeUnload`: https://reactrouter.com/api/hooks/useBeforeUnload
- Zustand persist: https://zustand.docs.pmnd.rs/reference/integrations/persisting-store-data
- FastAPI Form+File: https://fastapi.tiangolo.com/tutorial/request-forms-and-files/
- TanStack Query v5 invalidation: https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation
- PostgreSQL INSERT ON CONFLICT: https://www.postgresql.org/docs/current/sql-insert.html

**Конец документа.**
