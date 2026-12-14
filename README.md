<div align="center">

# 🖥️ PC Builder & Store

**Full-stack интернет-магазин комплектующих и готовых ПК с интерактивным 2D-конфигуратором**

**React 19 · TypeScript · FastAPI · PostgreSQL 18 · Redis 8 · Docker Compose**

[Русский](#русский) · [English](#english) · [GitHub](https://github.com/Addqd/configurable-pc-store) · [Автор](https://github.com/Addqd)

</div>

---

<a id="русский"></a>

# Русский

## Назначение и правовая информация

> **PC Builder & Store — некоммерческий учебный проект для портфолио, созданный исключительно для демонстрации навыков проектирования и разработки программного обеспечения.** Он не является действующим магазином, не осуществляет торговлю, не принимает настоящие платежи и не приносит дохода. Сведения о покупателях, заказах, продажах, отзывах и прочих действиях в демонстрационной базе вымышлены; любые совпадения с реальными людьми или событиями случайны. Упоминания производителей, товарных знаков и моделей служат исключительно для иллюстрации интерфейса и технических сценариев, без коммерческого использования, заявления о партнёрстве или одобрении со стороны правообладателей. Права на сторонние обозначения и материалы принадлежат их владельцам.
>
> **AI-assisted development:** при реализации использовались инструменты искусственного интеллекта как вспомогательные средства разработки. Проектные требования, архитектура и ключевые технические решения определялись человеком.
>
> **Автор и правообладатель оригинальных материалов проекта — [Addqd](https://github.com/Addqd). Все права защищены.** Публичный доступ к исходному коду предоставлен для ознакомления и локальной оценки портфолио, а не как открытая лицензия на дальнейшее распространение или коммерческое использование.

## Что это за проект

**PC Builder & Store** объединяет витрину компьютерных комплектующих, каталог готовых ПК, конструктор собственной сборки, личный кабинет покупателя и административную панель. Пользователь может изучить товары, подобрать компоненты, проверить их совместимость, сохранить конфигурацию и оформить **демонстрационный** заказ. Администратор управляет каталогом, пользователями и содержимым магазина, а также просматривает статистику и журнал событий.

Проект показывает полный путь данных — от нажатия кнопки в браузере до проверки бизнес-правил на сервере и сохранения результата в базе. Он предназначен для **локального запуска через Docker Compose**. Возможность размещения на VPS допускается архитектурой, но публичное развёртывание в текущую поставку не входит.

## Возможности магазина

| Раздел | Что можно сделать |
|---|---|
| **Главная страница** | Перейти к подбору комплектующих, готовым конфигурациям и конструктору через информационные блоки и подборки товаров. |
| **Каталог** | Найти товар по названию, воспользоваться подсказками поиска, отфильтровать предложения по категориям, производителям и характеристикам, отсортировать результаты и перейти между страницами. |
| **Страница товара** | Посмотреть фотографии, описание, цену, наличие, технические характеристики, рейтинг и отзывы; добавить товар в корзину или воспользоваться действием «Купить сейчас». |
| **Готовые ПК** | Просмотреть предварительно сформированные конфигурации как товары каталога. |
| **Конфигуратор ПК** | Выбрать комплектующие для своей сборки, увидеть общую стоимость, запросить проверку совместимости, сохранить конфигурацию и при выполнении условий добавить её в корзину. |
| **Корзина** | Собрать отдельные товары и комплектации, изменить количество и состав заказа, увидеть сумму и завершить демонстрационное оформление. |
| **Учётная запись** | Зарегистрироваться, войти по имени пользователя или email, изменить данные и пароль, управлять сохранёнными сборками, избранным и отзывами. |
| **Мои заказы** | Посмотреть историю оформленных заказов, включая сохранённый состав покупки и цены на момент оформления. |
| **Отзывы** | Читать опубликованные отзывы, оставлять отзыв о приобретённом товаре, редактировать и удалять собственные записи, видеть ответы магазина. |
| **Настройки интерфейса** | Переключаться между русским и английским языками, светлой и тёмной темами; просматривать цены в предусмотренных интерфейсом валютах. |

### Как пользоваться конструктором

Конструктор представляет собой **2D-список компонентов**, а не трёхмерную модель системного блока. Пользователь последовательно выбирает процессор, материнскую плату, видеокарту, оперативную память, накопитель, блок питания, корпус и охлаждение. Любую позицию можно заменить или убрать; общая стоимость пересчитывается.

Проверка запускается отдельно и выполняется на сервере. Система сопоставляет только характеристики, для которых имеются достоверные данные: например, сокеты CPU и платы, тип оперативной памяти, поддерживаемые форм-факторы, разъёмы и некоторые ограничения питания. **Несовместимость**, **совместимость** и **недостаток данных** различаются; отсутствующие параметры не угадываются. Проверка не гарантирует, что учтены все физические размеры и нюансы конкретной аппаратной конфигурации.

Неполную сборку можно сохранить для продолжения работы. Для добавления сборки в корзину интерфейс требует полный набор компонентов и успешную проверку совместимости; сервер повторно проверяет существенные условия при операциях с корзиной и заказом. Сохранённые конфигурации доступны в разделе **«Мои сборки»**.

### Что происходит при оформлении заказа

1. Покупатель добавляет товары или проверенную сборку в корзину либо выбирает «Купить сейчас».
2. Сервер проверяет доступность товаров, актуальные цены и условия оформления; для сборки дополнительно проверяет её состав.
3. Демонстрационный заказ сохраняется в PostgreSQL вместе со снимком состава и стоимости покупки.
4. Пользователь видит запись в личной истории заказов; администратор — соответствующие показатели в аналитике.

Оформление **не переводит реальные деньги**, не организует доставку и не означает физического резервирования товара. Для операции «Купить сейчас» предусмотрена защита от повторного создания одного и того же заказа.

### Административная панель

Раздел `/admin` доступен только учётным записям с соответствующими полномочиями. В нём предусмотрены:

- **Товары:** создание и изменение карточек, выбор категорий и редактирование характеристик, управление ценой, активностью, фотографиями и их порядком; поиск, фильтры, сортировка и подтверждение опасных действий.
- **Пользователи:** поиск и просмотр учётных записей, управление статусом и блокировкой; изменение ролей ограничено полномочиями владельца.
- **Отзывы:** административные операции над отзывами и ответами магазина в пределах доступных прав.
- **Аналитика:** сводные показатели заказов, продаж и товаров, графики по периодам и сравнение выбранных позиций. Показатели демонстрационной базы не отражают реальную коммерческую деятельность.
- **Журнал событий:** поиск и фильтрация действий по категории, результату и датам для просмотра истории операций.

Формы редактирования предусматривают подтверждения при удалении и защиту от случайной потери несохранённых изменений там, где она реализована.

### Демонстрационная учётная запись

В исходной документации к демонстрационному окружению указана следующая запись:

| Поле | Значение |
|---|---|
| Логин | `testuser12345` |
| Пароль | `testtest1234` |

Её доступность зависит от содержимого восстановленного дампа. Для проверки регистрации можно создать собственную локальную учётную запись. Доступ администратора не предоставляется автоматически каждому новому пользователю.

## Архитектура

### Сервисы и движение запросов

```mermaid
flowchart TB
    B["Браузер пользователя"] -->|"http://localhost:80"| N["Frontend · Nginx"]
    N -->|"Статические файлы"| R["React 19 + TypeScript"]
    R -->|"/api/v1/*"| N
    N -->|"Reverse proxy /api"| A["Backend · FastAPI"]
    A --> S["Сервисы и бизнес-правила"]
    S --> ORM["SQLAlchemy 2 + psycopg 3"]
    ORM --> PG[("PostgreSQL 18 · основной источник данных")]
    S <-->|"Повторные чтения · TTL · инвалидация"| REDIS[("Redis 8 · кэш")]
    A -->|"Файлы изображений"| MEDIA["backend/media · локальный каталог"]
```

**Frontend** отвечает за страницы и взаимодействия; **Nginx** отдаёт собранный сайт и направляет запросы `/api` и `/media` к FastAPI. **Backend** проверяет права доступа, обрабатывает запросы и применяет бизнес-правила. **PostgreSQL** хранит основные данные, **Redis** ускоряет повторные чтения, а загруженные изображения находятся в файловой системе, отдельно от БД.

### Проверка конфигурации ПК

```mermaid
flowchart TD
    START["Выбор восьми категорий компонентов"] --> SAVE["Можно сохранить текущий вариант"]
    START --> COMPLETE{"Сборка полная?"}
    COMPLETE -->|Нет| EDIT["Дополнить или изменить выбор"]
    COMPLETE -->|Да| CHECK["Запрос проверки к FastAPI"]
    CHECK --> RULES["Сравнение нормализованных характеристик"]
    RULES --> RESULT{"Результат"}
    RESULT -->|Совместимо| CART["Добавление в корзину с серверной перепроверкой"]
    RESULT -->|Несовместимо| FIX["Показать конфликты и исправить состав"]
    RESULT -->|Данных недостаточно| UNKNOWN["Показать неопределённые проверки"]
    FIX --> EDIT
    UNKNOWN --> EDIT
    EDIT --> COMPLETE
```

**Почему проверка на сервере:** браузер отвечает за удобный выбор, а окончательное решение должно опираться на единые правила и данные каталога. Это позволяет повторять проверку при действиях с корзиной и не доверять одному лишь состоянию интерфейса.

### API-контракт и состояние интерфейса

```mermaid
flowchart LR
    UI["React-компоненты"] --> Z["Zustand · локальное состояние"]
    UI --> Q["TanStack Query · запросы и серверное состояние"]
    Q --> CL["Orval · сгенерированный API-клиент"]
    CL --> VAL["Zod · проверка ответов"]
    CL --> API["FastAPI · OpenAPI / Pydantic"]
    API --> SRV["Сервисный слой"]
    SRV --> DB[("PostgreSQL")]
```

FastAPI формирует OpenAPI-спецификацию, Orval создаёт по ней типизированные запросы и React Query hooks, а Zod используется для проверки полученных данных во время выполнения. **Zustand** хранит клиентское состояние — например, текущий выбор в конструкторе. **TanStack Query** занимается загрузкой, обновлением и повторным использованием серверных данных. Генерируемые файлы находятся в `frontend/src/api/generated/` и не редактируются вручную.

### Аутентификация и защита данных

Система разделяет публичные страницы магазина и приватные данные пользователя. После входа используется короткоживущий JWT access token в памяти приложения; обновление сессии работает с refresh token в **HttpOnly cookie**, предусмотрены ротация refresh token, CSRF-защита соответствующих операций, отзыв сессий и хеширование паролей через **Argon2**. Доступ к административным маршрутам и приватным данным проверяется **на сервере**, а не только скрытием кнопок в браузере.

### Для чего нужен Redis

```mermaid
flowchart TD
    REQ["Повторный запрос каталога или аналитики"] --> KEY{"Подходящая запись есть в Redis?"}
    KEY -->|Да| HIT["Вернуть кэшированный результат"]
    KEY -->|Нет или Redis недоступен| PG["Прочитать актуальные данные из PostgreSQL"]
    PG --> OPTIONAL["По возможности сохранить результат с TTL"]
    OPTIONAL --> OUT["Вернуть ответ пользователю"]
    HIT --> OUT
    UPDATE["Изменение данных и успешный COMMIT"] --> INV["Инвалидация зависимого кэша"]
```

Redis снижает нагрузку на PostgreSQL при повторяющихся запросах. В проекте кэшируются подходящие чтения каталога, фильтров, страниц товаров, характеристик, поисковых подсказок, отзывов, избранного, отдельных показателей профиля, аналитики и справочников. Для курсов валют предусмотрено разделяемое кэшированное состояние. Записи имеют ограниченное время жизни; изменение исходных данных сопровождается механизмами инвалидации после успешной транзакции.

**Redis не является источником истины:** если он недоступен, поддерживаемые операции чтения возвращаются к PostgreSQL. В кэш намеренно не помещаются решения об авторизации, оформление заказа, текущее наличие, критичные цены, проверка совместимости и операции изменения пользовательских данных. Содержимое Redis не сохраняется между перезапусками — этот кэш можно восстановить автоматически.

## Технологии и инструменты

### Клиентская часть

| Технология | Роль в проекте |
|---|---|
| **React 19**, **React DOM**, **TypeScript 7** | Компоненты, рендеринг и типизация пользовательского интерфейса. |
| **Vite 8**, **@vitejs/plugin-react** | Локальный dev-сервер и production-сборка. |
| **Tailwind CSS 4**, **@tailwindcss/vite**, **cn** | Стили, дизайн-токены и объединение классов. |
| **React Router 8** | Переходы между страницами и маршруты личного кабинета и админки. |
| **Zustand 5** | Состояние клиента, в том числе конфигуратора и пользовательского интерфейса. |
| **TanStack Query 5** | Получение и актуализация серверных данных, локальный кэш запросов. |
| **Orval 8**, **OpenAPI**, **Zod 4** | Генерация типизированного API-клиента и проверка данных. |
| **i18next**, **react-i18next** | Русская и английская локализация. |
| **GSAP**, **Motion** | Анимации и переходы. |
| **Recharts** | Графики административной аналитики. |
| **Sonner** | Уведомления об успешных действиях и ошибках. |
| **React Icons** | Иконки интерфейса. |
| **date-fns**, **react-datepicker** | Работа с датами и выбор дат. |
| **@fontsource-variable/inter**, **@fontsource-variable/tektur**, **@fontsource/russo-one** | Локально подключённые шрифты. |
| **react-is** | Вспомогательная React-зависимость. |

### Серверная часть и данные

| Технология | Роль в проекте |
|---|---|
| **Python 3.15**, **FastAPI**, **Uvicorn** | Язык, веб-API и HTTP-сервер. |
| **Pydantic 2**, **Pydantic Settings**, **email-validator** | Схемы, проверка данных и конфигурация. |
| **SQLAlchemy 2**, **psycopg 3**, **PostgreSQL 18** | Модели, транзакции и постоянное хранение данных. |
| **Alembic** | История и применение изменений схемы БД при сопровождении проекта. |
| **Redis 8**, **redis-py** | Серверное кэширование с контролируемой инвалидацией. |
| **PyJWT**, **pwdlib**, **Argon2** | Токены, хеширование паролей и безопасность сессий. |
| **HTTPX** | HTTP-запросы к внешнему источнику курсов валют. |
| **python-multipart** | Приём форм и загружаемых изображений. |
| **uv**, **uv.lock** | Установка и фиксация Python-зависимостей. |
| **Poe the Poet** | Команды локальной разработки и проверок из `pyproject.toml`. |

### Развёртывание, тестирование и контроль качества

| Инструмент | Назначение |
|---|---|
| **Docker**, **Docker Compose** | Сборка и запуск четырёх связанных контейнеров. |
| **Nginx** | Раздача готового frontend и обратное проксирование к API. |
| **Node.js 24**, **npm** | Установка frontend-зависимостей и сборка внутри Docker. |
| **Vitest 5**, **React Testing Library**, **jest-dom**, **user-event**, **jsdom** | Проверки пользовательского интерфейса. |
| **pytest**, **pytest-asyncio**, **pytest-cov**, **HTTPX** | Модульные и интеграционные проверки backend. |
| **Oxlint**, **Ruff**, **mypy**, **TypeScript compiler** | Линтинг, форматирование и статические проверки. |
| **Semgrep** | Дополнительные правила статического анализа безопасности в настроенном процессе проверки кода. |
| **Swagger UI** | Интерактивная документация HTTP API. |

## Быстрый запуск на своём компьютере

**Для обычного просмотра магазина нужны только Docker Desktop (или Docker Engine с Compose), распакованный архив проекта и файл конфигурации `.env`.** Устанавливать отдельно Python, Node.js, npm, uv, Nginx, PostgreSQL или Redis не нужно.

### 1. Получить проект

Скачайте ZIP из [репозитория](https://github.com/Addqd/configurable-pc-store) (**Code → Download ZIP**) и распакуйте его. Убедитесь, что рядом с `compose.yaml` находятся папки `frontend/`, `backend/` и `database/`, включая `database/pc_builder.dump` и `database/init-db.sh`. Откройте PowerShell или терминал **в корне распакованной папки**.

### 2. Создать `.env`

В корне, рядом с `compose.yaml`, создайте текстовый файл **`.env`** со следующим содержимым:

```dotenv
POSTGRES_DB=pc_builder
POSTGRES_USER=pc_builder
POSTGRES_PASSWORD=REPLACE_WITH_YOUR_OWN_STRONG_PASSWORD
JWT_SECRET_KEY=REPLACE_WITH_A_RANDOM_PRIVATE_SECRET_OF_AT_LEAST_32_CHARACTERS
```

Замените оба значения-заглушки **собственными** секретами; `JWT_SECRET_KEY` должен содержать не менее 32 символов. Файл `.env` не публикуется в Git и не должен передаваться посторонним. Остальные настройки подключения внутри Docker уже заданы в `compose.yaml` (`db:5432` и `redis:6379`). Для локального HTTP применяется режим `APP_ENV=development` с `COOKIE_SECURE=false`.

**Это обязательный подготовительный шаг:** текущий Compose не генерирует секреты автоматически, поэтому сценарий установки состоит из настройки `.env` и **одной команды запуска**.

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

### Важные особенности демонстрационных данных

- **База восстанавливается один раз.** `pg_restore` срабатывает только при инициализации нового пустого тома PostgreSQL. Повторный запуск Compose или пересборка образов **не перезаписывают** уже существующие записи. Дамп содержит данные на момент создания снимка, а не изменения, сделанные после него.
- **Фотографии отдельно от дампа.** Загруженные администратором файлы находятся в `backend/media/`, который исключён из Git. В ZIP из GitHub этих файлов может не быть. Строки о фотографиях сохраняются в БД, но для отображения всех исходных изображений необходимо отдельно предоставить соответствующие файлы в `backend/media/`. Встроенные в frontend изображения и предусмотренные заглушки не заменяют отсутствующие оригиналы.
- **Медиа сохраняются на хосте.** Папка `./backend/media` подключена к backend-контейнеру как bind mount. При работе через Linux необходимо обеспечить непривилегированному пользователю backend права на запись в эту папку.
- **Кэш временный.** Redis не хранит данные на диске; после перезапуска он постепенно заполняется заново.
- **Обновление схемы — отдельная задача.** Восстановление дампа на пустом томе не означает автоматическое применение будущих миграций к уже существующей базе.
- **Простая проверка после установки:** откройте главную, каталог и карточку товара; войдите в демонстрационный аккаунт или зарегистрируйте новый и проверьте конструктор и корзину. Полнота галерей зависит от наличия файлов `backend/media`.

## Разработка и проверки

Docker — основной способ **демонстрационного запуска**. Для работы непосредственно над исходным кодом предусмотрены отдельные команды.

| Область | Команды | Что делают |
|---|---|---|
| Backend | `cd backend` → `uv sync` → `uv run poe dev` | Устанавливают зависимости и запускают FastAPI с автообновлением. |
| Backend | `uv run poe check` | Ruff lint → проверка форматирования → mypy → pytest. |
| Backend | `uv run poe test`, `uv run poe coverage` | Тесты и отчёт о покрытии. |
| Frontend | `cd frontend` → `npm ci` → `npm run dev` | Устанавливают зависимости и запускают Vite. |
| Frontend | `npm run lint`, `npm run test:run`, `npm run build` | Линтинг, тесты и production-сборка. |
| API | `npm run api:generate` из `frontend/` | Обновляет клиент Orval по запущенному OpenAPI endpoint. |

Обычный dev-сервер frontend работает на `http://localhost:5173`, backend — на `http://127.0.0.1:8000`. При локальном запуске вне Docker backend использует настройки БД из `.env`; это **другой** способ работы, не обязательный для посетителя портфолио. При одновременном запуске dev- и Docker-серверов учитывайте конфликты портов.

Для интеграционных тестов, меняющих данные, требуется **изолированная тестовая PostgreSQL-база** и `PC_BUILDER_TEST_DATABASE_URL`. Не направляйте такие тесты на демонстрационную или рабочую БД: проект проверяет имя тестовой базы и не должен изменять основное хранилище тестовыми сценариями.

## Структура репозитория

```text
configurable-pc-store/
├── backend/
│   ├── app/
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

## Границы поставки и развёртывание

Проект представляет собой **локальную демонстрацию интернет-магазина**: настоящие платежи, доставка, движение реального склада, 3D-представление сборки, публичный маркетплейс сборок и сравнение товаров между собой не реализуются. Все заказы и аналитические показатели являются учебными.

При необходимости приложение **можно адаптировать для VPS**, однако текущая конфигурация Compose предназначена для локального компьютера. Публичный сервер, домен, HTTPS, управление production-секретами, резервное копирование, мониторинг и защита сетевого периметра в неё не включены. Нельзя считать локальные настройки cookies и открываемых портов готовой конфигурацией для интернета.

## Авторство и права

**Автор и правообладатель оригинального кода, архитектуры и документации: [Addqd](https://github.com/Addqd).**

**© 2026 Addqd. All rights reserved. / Все права защищены.**

Публикация исходного кода служит целям демонстрации портфолио. Разрешены ознакомление с проектом и его локальный запуск для оценки; отдельная открытая лицензия на распространение, модификацию для сторонних продуктов или коммерческое использование не предоставляется. Для получения дополнительных разрешений обратитесь к автору. Сторонние бренды и материалы остаются собственностью соответствующих правообладателей.

---

<a id="english"></a>

# English

## Purpose and legal notice

> **PC Builder & Store is a non-commercial educational portfolio project created solely to demonstrate software design and engineering skills.** It is not an operating retailer, does not conduct actual sales, does not process real payments, and generates no revenue. Customer profiles, orders, sales figures, reviews, and other activity contained in the demonstration database are fictional; any resemblance to real individuals or events is coincidental. References to manufacturers, trademarks, and product models are included strictly to illustrate interface and technical use cases, without commercial use or any claim of affiliation, endorsement, or partnership. Third-party trademarks and materials remain the property of their respective owners.
>
> **AI-assisted development:** artificial intelligence tools were used as supporting development aids. Project requirements, architecture, and key technical decisions were determined by a human.
>
> **Author and rights holder of the project's original materials: [Addqd](https://github.com/Addqd). All rights reserved.** The source code is publicly accessible for portfolio review and local evaluation, not under an open license allowing redistribution or commercial use.

## About the project

**PC Builder & Store** brings together a computer components storefront, a catalog of preconfigured PCs, a custom PC builder, a customer account area, and an administration panel. Visitors can explore products, select components, validate compatibility, save configurations, and place **demonstration-only** orders. Administrators manage the catalog, users, and store content, and inspect statistics and activity logs.

The project demonstrates the complete data flow from a browser interaction through server-side business rules to persistent storage. It is designed for **local execution with Docker Compose**. Its architecture can be adapted for deployment on a VPS, but public hosting is not included in the current setup.

## Store features

| Area | What you can do |
|---|---|
| **Home page** | Navigate to components, preconfigured systems, and the PC builder through featured content and product selections. |
| **Catalog** | Search by name, use search suggestions, filter by category, manufacturer, and technical characteristics, sort results, and browse pages. |
| **Product details** | View images, descriptions, prices, availability, technical specifications, ratings, and reviews; add a product to the cart or use Buy Now. |
| **Prebuilt PCs** | Explore predefined computer configurations presented as catalog products. |
| **PC builder** | Select parts for a custom configuration, see its total cost, request a compatibility check, save the configuration, and add it to the cart when the requirements are satisfied. |
| **Shopping cart** | Combine individual products and builds, edit quantities and items, review totals, and complete a simulated checkout. |
| **Customer account** | Register, sign in with a username or email, update account details and password, and manage saved builds, favorites, and reviews. |
| **Order history** | Review previous simulated orders, including snapshots of purchased items and prices at checkout. |
| **Reviews** | Read published reviews, review purchased products, edit or remove your reviews, and see store responses. |
| **Interface preferences** | Switch between Russian and English, light and dark themes, and the display currencies supported by the interface. |

### Using the PC builder

The builder uses a **2D component list**, not a three-dimensional PC model. The user selects a processor, motherboard, graphics card, memory, storage, power supply, case, and cooling system. Parts can be replaced or removed, and the total cost is recalculated.

Compatibility is checked separately on the server. The system compares only specifications backed by structured evidence, such as CPU and motherboard sockets, memory type, supported form factors, connectors, and selected power limits. It distinguishes **compatible**, **incompatible**, and **insufficient information** rather than inventing missing specifications. Not every physical clearance or hardware-specific edge case can be verified.

An incomplete configuration can be saved for later. To add a build to the cart, the interface requires all component slots and a successful compatibility check; the backend repeats critical validation during cart and order operations. Saved configurations are accessible under **My Builds**.

### What happens during checkout

1. The customer adds products or a verified build to the cart, or selects Buy Now.
2. The backend checks product availability, current prices, and checkout conditions; for a build, it also validates its components.
3. A demonstration order is stored in PostgreSQL together with a snapshot of the purchased items and prices.
4. The customer sees the order in their account history; corresponding figures appear in administrative analytics.

Checkout **does not move real funds**, arrange shipping, or physically reserve stock. Buy Now includes protection against creating duplicate orders for the same purchase request.

### Administration panel

The `/admin` area requires an account with the appropriate permissions. Its main capabilities include:

- **Products:** create and edit product cards, select categories and edit specifications, manage prices, activity status, images and their order; search, filter, sort, and confirm sensitive actions.
- **Users:** find and inspect accounts, manage status and blocking; role changes are restricted by owner privileges.
- **Reviews:** perform authorized moderation and store-response operations.
- **Analytics:** review order, sales, and product metrics, time-based charts, and comparisons between selected products. Figures in the demonstration database do not represent real business activity.
- **Event log:** search and filter actions by category, outcome, and date to inspect operational history.

Editing forms include deletion confirmations and protection against accidentally discarding unsaved changes where implemented.

### Demonstration account

The original documentation for the demonstration environment identifies this account:

| Field | Value |
|---|---|
| Username | `testuser12345` |
| Password | `testtest1234` |

Availability depends on the restored database dump. You can also register a new local account to explore the registration flow. Administrative access is not granted automatically to new accounts.

## Architecture

### Services and request flow

```mermaid
flowchart TB
    B["User's browser"] -->|"http://localhost:80"| N["Frontend · Nginx"]
    N -->|"Static files"| R["React 19 + TypeScript"]
    R -->|"/api/v1/*"| N
    N -->|"Reverse proxy /api"| A["Backend · FastAPI"]
    A --> S["Services and business rules"]
    S --> ORM["SQLAlchemy 2 + psycopg 3"]
    ORM --> PG[("PostgreSQL 18 · source of truth")]
    S <-->|"Repeated reads · TTL · invalidation"| REDIS[("Redis 8 · cache")]
    A -->|"Product image files"| MEDIA["backend/media · local directory"]
```

**Frontend** renders pages and handles user interactions; **Nginx** serves the built application and forwards `/api` and `/media` requests to FastAPI. **Backend** validates permissions, processes requests, and enforces business rules. **PostgreSQL** persists authoritative data, **Redis** accelerates repeated reads, and uploaded image files live outside the database.

### PC configuration validation

```mermaid
flowchart TD
    START["Choose parts from eight component categories"] --> SAVE["Optionally save the current configuration"]
    START --> COMPLETE{"All slots filled?"}
    COMPLETE -->|No| EDIT["Complete or edit the selection"]
    COMPLETE -->|Yes| CHECK["Request compatibility validation from FastAPI"]
    CHECK --> RULES["Compare normalized specifications"]
    RULES --> RESULT{"Result"}
    RESULT -->|Compatible| CART["Add to cart with server-side revalidation"]
    RESULT -->|Incompatible| FIX["Show conflicts and revise components"]
    RESULT -->|Insufficient data| UNKNOWN["Show unresolved checks"]
    FIX --> EDIT
    UNKNOWN --> EDIT
    EDIT --> COMPLETE
```

**Why server-side validation:** the browser provides an accessible selection experience, while final decisions must use one authoritative set of catalog data and rules. This also allows the server to repeat validation on cart operations rather than trusting frontend state alone.

### API contract and client state

```mermaid
flowchart LR
    UI["React components"] --> Z["Zustand · local state"]
    UI --> Q["TanStack Query · requests and server state"]
    Q --> CL["Orval · generated API client"]
    CL --> VAL["Zod · response validation"]
    CL --> API["FastAPI · OpenAPI / Pydantic"]
    API --> SRV["Service layer"]
    SRV --> DB[("PostgreSQL")]
```

FastAPI exposes an OpenAPI specification; Orval uses it to generate typed request functions and React Query hooks; Zod performs runtime validation of API data. **Zustand** holds client-side state, such as the current component selection. **TanStack Query** loads, refreshes, and reuses server data. Generated code is stored under `frontend/src/api/generated/` and is not edited manually.

### Authentication and data security

The application separates public storefront pages from private account data. Authentication uses a short-lived JWT access token kept in application memory; session renewal uses a refresh token in an **HttpOnly cookie**. Refresh-token rotation, CSRF safeguards for the relevant operations, server-side session revocation, and password hashing with **Argon2** are implemented. Permissions for private and administrative operations are verified **by the backend**, not solely by hiding interface controls.

### Why Redis is used

```mermaid
flowchart TD
    REQ["Repeated catalog or analytics request"] --> KEY{"Matching Redis entry?"}
    KEY -->|Yes| HIT["Return cached result"]
    KEY -->|No or Redis unavailable| PG["Read current data from PostgreSQL"]
    PG --> OPTIONAL["Store with a TTL if available"]
    OPTIONAL --> OUT["Return response"]
    HIT --> OUT
    UPDATE["Data change and successful COMMIT"] --> INV["Invalidate dependent cache entries"]
```

Redis reduces PostgreSQL load for repeated queries. Eligible reads include catalog pages, filters, product details, specifications, suggestions, published reviews, favorites, selected account metrics, administrative analytics, and reference dictionaries. Currency exchange rates also use a shared cached snapshot. Entries expire after a bounded TTL, and changes to source data trigger invalidation mechanisms after successful database transactions.

**Redis is not the source of truth:** supported read paths fall back to PostgreSQL when caching is unavailable. Authorization decisions, checkout processing, live stock, critical prices, compatibility decisions, and user-data mutations are deliberately not cached. Redis persistence is disabled; the cache repopulates automatically after a restart.

## Technologies and tooling

### Frontend

| Technology | Purpose |
|---|---|
| **React 19**, **React DOM**, **TypeScript 7** | Components, rendering, and type-safe UI code. |
| **Vite 8**, **@vitejs/plugin-react** | Local development server and production builds. |
| **Tailwind CSS 4**, **@tailwindcss/vite**, **cn** | Styles, design tokens, and class composition. |
| **React Router 8** | Navigation and routes for customer and administrative pages. |
| **Zustand 5** | Local application and PC builder state. |
| **TanStack Query 5** | Server-state requests, refreshes, and caching. |
| **Orval 8**, **OpenAPI**, **Zod 4** | Typed API generation and runtime validation. |
| **i18next**, **react-i18next** | Russian and English localization. |
| **GSAP**, **Motion** | Interface motion and transitions. |
| **Recharts** | Administrative analytics charts. |
| **Sonner** | User-facing notifications. |
| **React Icons** | UI icons. |
| **date-fns**, **react-datepicker** | Date handling and date-selection UI. |
| **@fontsource-variable/inter**, **@fontsource-variable/tektur**, **@fontsource/russo-one** | Bundled local fonts. |
| **react-is** | Supporting React package. |

### Backend and data

| Technology | Purpose |
|---|---|
| **Python 3.15**, **FastAPI**, **Uvicorn** | Backend language, web API, and HTTP server. |
| **Pydantic 2**, **Pydantic Settings**, **email-validator** | Schemas, validation, and configuration. |
| **SQLAlchemy 2**, **psycopg 3**, **PostgreSQL 18** | Models, transactions, and persistent relational storage. |
| **Alembic** | Database schema migrations during maintenance. |
| **Redis 8**, **redis-py** | Server-side caching and invalidation. |
| **PyJWT**, **pwdlib**, **Argon2** | Tokens, password hashing, and session security. |
| **HTTPX** | External HTTP requests for exchange rates. |
| **python-multipart** | Form handling and image uploads. |
| **uv**, **uv.lock** | Python dependency management and reproducible resolution. |
| **Poe the Poet** | Local development and quality-check commands from `pyproject.toml`. |

### Deployment, testing, and code quality

| Tool | Purpose |
|---|---|
| **Docker**, **Docker Compose** | Build and run four connected containers. |
| **Nginx** | Serve production frontend files and reverse-proxy the API. |
| **Node.js 24**, **npm** | Install and build the frontend inside Docker. |
| **Vitest 5**, **React Testing Library**, **jest-dom**, **user-event**, **jsdom** | UI testing. |
| **pytest**, **pytest-asyncio**, **pytest-cov**, **HTTPX** | Backend unit and integration testing. |
| **Oxlint**, **Ruff**, **mypy**, **TypeScript compiler** | Linting, formatting, and static checks. |
| **Semgrep** | Additional security-oriented static analysis in the configured code-checking workflow. |
| **Swagger UI** | Interactive HTTP API documentation. |

## Quick start on your computer

**To browse the store, you only need Docker Desktop (or Docker Engine with Compose), an extracted project archive, and a `.env` configuration file.** You do not need to install Python, Node.js, npm, uv, Nginx, PostgreSQL, or Redis separately.

### 1. Get the project

Download the ZIP from the [repository](https://github.com/Addqd/configurable-pc-store) (**Code → Download ZIP**) and extract it. Verify that `compose.yaml` and the `frontend/`, `backend/`, and `database/` folders are present, including `database/pc_builder.dump` and `database/init-db.sh`. Open PowerShell or another terminal **in the extracted project's root directory**.

### 2. Create `.env`

Create a file named **`.env`** next to `compose.yaml` with the following content:

```dotenv
POSTGRES_DB=pc_builder
POSTGRES_USER=pc_builder
POSTGRES_PASSWORD=REPLACE_WITH_YOUR_OWN_STRONG_PASSWORD
JWT_SECRET_KEY=REPLACE_WITH_A_RANDOM_PRIVATE_SECRET_OF_AT_LEAST_32_CHARACTERS
```

Replace both placeholders with **your own** secrets; `JWT_SECRET_KEY` must have at least 32 characters. Keep `.env` out of Git and do not share it. The container-to-container database and Redis addresses are already configured in `compose.yaml` (`db:5432` and `redis:6379`). The local HTTP configuration uses `APP_ENV=development` and `COOKIE_SECURE=false`.

**This is a required setup step:** the current Compose configuration does not generate secrets for you. Installation therefore requires a `.env` file and then **one startup command**.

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

### Important notes about demonstration data

- **Database restore happens once.** `pg_restore` runs only when PostgreSQL initializes a new empty volume. Re-running Compose or rebuilding images **does not overwrite** existing records. The dump reflects the data at the time it was exported, not subsequent changes.
- **Photos are separate from the dump.** Administrator-uploaded files live under `backend/media/`, which is excluded from Git. These files may be absent from a GitHub ZIP. Database rows can reference photos even when their actual image files are missing. To display the original photos, separately provide the matching files under `backend/media/`. Bundled frontend images and placeholders do not replace missing originals.
- **Media persists on the host.** The `./backend/media` folder is bind-mounted into the backend container. On Linux, ensure that the backend's unprivileged user can write to that directory.
- **The cache is temporary.** Redis does not persist data to disk; cached entries are rebuilt as requests arrive.
- **Schema upgrades are separate.** Restoring a dump to an empty volume does not automatically apply future migrations to an existing database.
- **A basic verification path:** open the homepage, catalog, and a product; sign in with the demo account or create a new account; try the builder and cart. Gallery completeness depends on the presence of files under `backend/media`.

## Development and checks

Docker is the primary way to **run the portfolio demonstration**. Direct source-code development uses separate commands.

| Area | Commands | Purpose |
|---|---|---|
| Backend | `cd backend` → `uv sync` → `uv run poe dev` | Install dependencies and run FastAPI with auto-reload. |
| Backend | `uv run poe check` | Ruff lint → formatting check → mypy → pytest. |
| Backend | `uv run poe test`, `uv run poe coverage` | Tests and coverage report. |
| Frontend | `cd frontend` → `npm ci` → `npm run dev` | Install dependencies and run Vite. |
| Frontend | `npm run lint`, `npm run test:run`, `npm run build` | Lint, test, and production build. |
| API | `npm run api:generate` from `frontend/` | Regenerate Orval code from the running OpenAPI endpoint. |

The standard frontend dev server runs at `http://localhost:5173` and the backend at `http://127.0.0.1:8000`. When running outside Docker, the backend reads local database settings from `.env`. This is a **separate** development workflow and is not required for a portfolio visitor. Be aware of port conflicts when running development and containerized servers simultaneously.

Integration tests that modify data require an **isolated PostgreSQL test database** and `PC_BUILDER_TEST_DATABASE_URL`. Never point these tests at the demonstration or production database: the project validates test database names to prevent destructive test operations on the main store.

## Repository structure

```text
configurable-pc-store/
├── backend/
│   ├── app/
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

## Distribution scope and hosting

This is a **locally hosted e-commerce demonstration**: real payment processing, delivery, physical warehouse operations, a 3D build view, a public marketplace for user builds, and product-to-product comparison are not part of the application. All orders and analytics are educational sample activity.

The project **can be adapted for a VPS**, but the current Compose setup is intended for a local computer. Public hosting, a domain, HTTPS, production secret management, backups, monitoring, and network perimeter security are not included. Do not treat the local cookie and port settings as internet-ready configuration.

## Authorship and rights

**Author and rights holder of the original source code, architecture, and documentation: [Addqd](https://github.com/Addqd).**

**© 2026 Addqd. All rights reserved. / Все права защищены.**

The source code is published for portfolio review. Reading it and running it locally for evaluation are permitted; no general open-source license for redistribution, use in third-party products, or commercial exploitation is granted. Contact the author for further permissions. Third-party trademarks and materials remain the property of their respective owners.

---

<div align="center">

**PC Builder & Store · Portfolio Demonstration · © 2026 [Addqd](https://github.com/Addqd)**

</div>
