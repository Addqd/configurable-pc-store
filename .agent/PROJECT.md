# PC Builder & Store --- Project Context

## Project purpose and status

PC Builder & Store is a full-stack portfolio project: a PC-component and
prebuilt-PC storefront with a 2D configurator, user account features, an
admin area, and two AI assistants.

The repository contains an implemented local demonstration, not a live
commercial store. Demonstration orders and business data are not real
transactions. The application does not collect real payments or provide
a production payment/delivery workflow. Public production deployment is
not part of the current scope.

Use the current source code, tests, package manifests, lockfiles, and
Docker Compose configuration as the implementation source of truth. This
file records durable product and architecture decisions. Update it only
when a change has been verified in the code.

## Technology stack

### Frontend

-   React 19 and TypeScript
-   Vite 8 and Tailwind CSS 4
-   Zustand for client-side application/UI state
-   TanStack Query 5 for server state, caching, mutations, and
    invalidation
-   React Router 8
-   Zod for runtime validation
-   Orval for generating the TypeScript API client, query hooks, and
    schemas from the FastAPI OpenAPI contract
-   CopilotKit React Core with AG-UI integration for the AI chat
    experience
-   i18next/react-i18next for Russian and English localization

### Backend and infrastructure

-   Python 3.15+
-   FastAPI and Pydantic
-   Pydantic AI with AG-UI integration
-   SQLAlchemy 2 and Alembic
-   PostgreSQL 18
-   Redis 8
-   psycopg 3
-   JWT-based authentication and Argon2 password hashing
-   Docker Compose

The current Compose application contains four services: `db`, `redis`,
`backend`, and `frontend`.

## Local development

-   Frontend Vite server: `npm run dev` from `frontend/`, normally on
    `http://localhost:5173`.
-   Backend server: `uv run poe dev` from `backend/`, normally on
    `http://127.0.0.1:8000`.
-   Compose exposes the frontend on port `80`, backend on `8000`,
    PostgreSQL on host port `55432`, and Redis on `6379`, bound to
    localhost in the current Compose file.
-   Frontend checks: `npm run lint`, `npm run test:run`, and
    `npm run build`.
-   Backend checks: `uv run poe check` (lint, format check, type check,
    and tests).
-   The generated frontend API client is maintained through
    `npm run api:generate`; generated files are not edited manually.

Do not copy secrets or environment values into this file. Do not assume
that a local service is running merely because its configuration exists.

## Application areas and routes

The current frontend route table includes:

-   `/` --- storefront home page.
-   `/catalog` --- public catalogue, including prebuilt PCs.
-   `/products/:slug` --- product details.
-   `/builder` --- 2D PC configurator.
-   `/cart` --- shopping cart.
-   `/account` --- account/profile.
-   `/account/reviews` --- the user's reviews.
-   `/account/favorites` --- the user's favourites.
-   `/account/orders` --- the user's order history.
-   `/builds` --- the signed-in user's private saved builds.
-   `/admin` --- administration area, with product, user, review,
    analytics, and event sections.

Login and registration are modal flows, not separate public routes.

Public prebuilt PCs are catalogue products (category `prebuilt`). They
are not user-saved builds and do not use the private `/builds` page.

## AI architecture

The project has two distinct AI orchestrators. They share the store's
application domain but have different users, tools, and authorization
boundaries.

### UXO --- User Experience Orchestrator

UXO is the customer-facing PC Builder AI assistant.

-   One root orchestrator communicates with the customer and selectively
    delegates work to three specialist agents:
    -   **Catalog Agent** --- product discovery, product details,
        filters, and image-based product identification/search.
    -   **Builder Agent** --- PC configuration, compatibility-aware
        build proposals, and build changes.
    -   **Value Agent** --- budget optimization, price comparison, and
        price/performance analysis.
-   Specialist tools are typed and validated. They are read-only or
    proposal-only; they do not have arbitrary database-write, raw SQL,
    shell, or unrestricted HTTP access.
-   A request-wide execution budget and timeout limits bound the work of
    the orchestrator and its specialists.
-   The orchestrator validates structured specialist results before
    presenting proposals to the customer.
-   The chat UI should communicate meaningful progress and completed
    actions in user-facing language. Do not expose internal tool names
    or raw implementation details.

### BAO --- Business Automation Orchestrator

BAO is the administrative assistant.

-   One root orchestrator delegates to three specialist agents:
    -   **Search Agent** --- finds administrative records.
    -   **Analysis Agent** --- answers data questions and prepares
        analytical results.
    -   **Editor Agent** --- prepares proposed changes to supported
        catalogue or review data.
-   Specialists do not call one another. The orchestrator coordinates
    delegation and navigation; it is not itself the database write path.
-   The Editor Agent prepares a proposal. It must not claim that a
    change has been saved merely because a proposal was generated.
-   The only BAO write path is the existing server-side execution flow
    in `backend/app/ai/bao/execution.py`. It supports controlled
    apply/undo/discard transitions.
-   Preserve administrator/owner role checks, owner-scoped references
    and proposals, proposal revision checks, reconciliation against
    current stored values, and the explicit administrator action that
    applies a proposal.
-   Never add a model-controlled or client-only bypass around this
    execution flow.

## Store and business-logic invariants

### Catalogue and products

-   The public catalogue contains ordinary components,
    peripherals/accessories, and prebuilt PCs.
-   Prebuilt PCs are catalogue products; user-created builds are private
    saved objects.
-   Search, filtering, sorting, and pagination must use the existing
    backend/API contracts. Do not introduce a second client-side source
    of truth for catalogue data.

### 2D PC configurator

The configurator has eight component slots:

1.  CPU
2.  Motherboard
3.  GPU
4.  RAM
5.  Storage
6.  Power supply
7.  Case
8.  Cooling

Compatibility is evaluated on the backend using normalized structured
characteristics, not guessed from product names or descriptions.

The compatibility result has three meaningful states:

-   `compatible` --- all eight required components are present and all
    implemented checks pass.
-   `incompatible` --- at least one implemented check proves a conflict.
-   `unknown` --- required components or structured data are missing, so
    the relevant check cannot be established.

Missing data must not be guessed. A `compatible` result means the
configuration passed the implemented rule set; it is not a guarantee
that every physical dimension, cable, BIOS revision, or real-world
assembly constraint has been checked.

The server revalidates relevant compatibility, stock, and price
conditions during cart operations. Preserve the existing distinction
between checking a configuration, saving it, and adding it to the cart.

### Saved builds, cart, and orders

-   User-saved builds are private. Ownership and authorization are
    enforced by the backend, not only by frontend visibility.
-   The `/builds` route is the private saved-build area for the current
    user.
-   A custom PC build is represented as one cart line item. Its nested
    components are shown as the build's contents and must not be counted
    again as separate cart items.
-   Orders are demonstrational. Preserve a snapshot of the purchased
    item composition and prices at the time of the order rather than
    recalculating historical orders from the current catalogue.
-   There is no real payment or delivery integration and no separate
    `/checkout` route.

### Currency

-   Monetary values stored and processed by the backend are in RUB.
-   Other currencies are presentation-only conversions. Do not send
    converted display values back to the backend or use them for
    authoritative price comparisons, sorting, cart totals, or historical
    order values.
-   The currency-rate endpoint is public and separate from authenticated
    store operations. Preserve its existing validation and fallback
    behavior when changing currency-related code.

## AI chat experience

-   The storefront PC Builder AI host is mounted once in the shared
    application shell and remains mounted across storefront route
    changes. Do not mount a duplicate chat host inside individual pages.
-   Preserve the approved desktop behavior: a compact floating chat that
    expands into the main chat modal and can collapse back smoothly. The
    mobile experience is full-screen; change it only when the user
    explicitly requests mobile work.
-   Chat history and chat state are session-scoped client-side
    state/cache. Do not add a database chat-history table or persistent
    server-side chat history without explicit approval.
-   Show useful user-facing progress and completed actions. Do not
    display internal tool names or raw orchestration details.

## Shared frontend behavior

### Error handling

-   `frontend/src/components/error/ErrorPage.tsx` is the shared
    full-screen page for HTTP statuses `403`, `404`, `429`, `500`, and
    `503`.
-   A primary query triggers a full-screen error only when it has failed
    and has no data. If cached data remains available after a failed
    background refetch, keep rendering that data.
-   Other HTTP errors, network errors, schema-validation errors, form
    errors, and mutation errors remain local to the relevant feature.
-   Preserve the existing route-level error boundary and its
    navigation-based reset behavior. Do not add a second global
    transport layer, global interceptor, or dedicated error routes.

### Notifications

-   `frontend/src/lib/notifications.ts` is the single owner of
    notification state, queueing, deadlines, dismissal, and session
    isolation. `frontend/src/components/ui/sonner.tsx` is the single
    global renderer.
-   Notifications have a five-second visible lifetime, no hover/focus
    pause, a FIFO queue, and a maximum of three visible cards.
-   Private notifications are bound to the session identity (account ID
    and session generation). A session change invalidates and clears
    notifications from the previous session.
-   Feature components must use the shared `notifications` API. Do not
    add feature-specific Toasters, independent toast timers, or a second
    notification queue.
-   Notification text must use localization keys and must not expose raw
    server errors, tokens, or stack traces.

## Design and interaction principles

-   The application supports Russian and English, plus light and dark
    themes.
-   The approved dark palette is:
    -   Background: `#08090C`
    -   Header/footer: `#0E1015`
    -   Cards: `#14171D`
    -   Borders: `#252932`
    -   Primary text: `#F5F6F8`
    -   Secondary text: `#9298A5`
    -   Accent: `#67C9FF`
-   The visual identity uses Tektur for display/brand typography and
    Inter for interface text.
-   Use the existing design tokens and CSS-variable theme system for
    themed surfaces. Do not assume Tailwind `dark:` utilities are the
    application's theme switch; in this project they are tied to the
    configured color-scheme behavior.
-   Keep the established desktop layout and component patterns.
    Mobile/tablet changes require an explicit request.
-   Preserve existing loading, error, empty, and success states. Do not
    replace meaningful states with blank content or empty arrays.

## Cross-cutting implementation principles

-   Keep server state in TanStack Query and client/UI state in Zustand
    according to existing feature patterns.
-   Preserve the existing API contracts, generated-client workflow,
    authentication/session isolation, and query-cache boundaries.
-   Keep authorization and validation on the backend. A hidden button or
    client-side check is not a security boundary.
-   Keep AI actions bounded, observable, and reversible where the
    existing proposal workflow supports it.
-   Do not introduce 3D/WebGL/GLB, product comparison, real
    checkout/payment processing, or new infrastructure without an
    explicit product decision.
