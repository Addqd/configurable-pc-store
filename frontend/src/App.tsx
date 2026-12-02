import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import {
  createBrowserRouter, Navigate, Outlet, RouterProvider, type RouteObject,
} from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './api/queryClient'
import { useTranslation } from 'react-i18next'
import { useThemeStore, applyStoredTheme } from './stores/themeStore'
import { useAccountStore } from './stores/accountStore'
import { useBuilderStore } from './stores/builderStore'
import { useUIStore } from './stores/uiStore'
import { HomePage } from './pages/HomePage'
import { CatalogPage } from './pages/CatalogPage'
import { BuilderPage } from './pages/BuilderPage'
import { CartPage } from './pages/CartPage'
import { ProductPage } from './pages/ProductPage'
import { AccountPage } from './pages/AccountPage'
import { MyReviewsPage } from './pages/MyReviewsPage'
import { OrdersPage } from './pages/OrdersPage'
import { FavoritesPage } from './pages/FavoritesPage'
import { SavesPage } from './pages/SavesPage'
import { NotFound } from './pages/NotFound'
import { AuthModal } from './components/AuthModal'
import { Toaster } from './components/ui/sonner'
import { RouteScrollManager } from './navigation/RouteScrollManager'
import { RouteErrorBoundary } from './components/error/ErrorBoundary'
import { FullscreenErrorContext } from './components/error/fullscreenErrorContext'
import { AdminGate } from './admin/access'
import { AdminProductsPage } from './pages/admin/AdminProductsPage'
import { AdminProductFormPage } from './pages/admin/AdminProductFormPage'
import { AdminUsersPage } from './pages/admin/AdminUsersPage'
import { AdminAnalyticsPage } from './pages/admin/AdminAnalyticsPage'
import { AdminEventsPage } from './pages/admin/AdminEventsPage'

function LangUpdater() {
  const { i18n } = useTranslation()
  useEffect(() => {
    const update = () => {
      const lang = i18n.language || 'ru'
      document.documentElement.lang = lang
      document.title = lang === 'en'
        ? 'PC Builder — Components, Prebuilts & Configurator'
        : 'PC Builder — Комплектующие, Сборки и Конфигуратор'
    }
    update()
    i18n.on('languageChanged', update)
    return () => { i18n.off('languageChanged', update) }
  }, [i18n])
  return null
}

function AppStateEffects() {
  const isDark = useThemeStore((s) => s.isDark)
  const accountId = useAccountStore((s) => s.activeAccountId)
  const restore = useAccountStore((s) => s.restore)
  /**
   * Whether the session has already been resolved for this page load (#8).
   *
   * A restored draft must not be judged before its owner is known: at first paint
   * `activeAccountId` is always `null`, so comparing immediately would clear the
   * signed-in user's own draft on every reload.
   */
  const [sessionKnown, setSessionKnown] = useState(false)
  // Remove the static pre-mount placeholder declared in `index.html` in the same
  // frame the application first paints, so it never covers rendered content.
  useLayoutEffect(() => { document.getElementById('boot-splash')?.remove() }, [])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      await restore()
      if (!cancelled) setSessionKnown(true)
    })()
    return () => { cancelled = true }
  }, [restore])
  useEffect(() => { document.documentElement.classList.toggle('dark', isDark) }, [isDark])
  /**
   * Keeps the persisted builder draft with its owner (#8).
   *
   * - a draft created as a guest (`null`) belongs to whoever signs in first, so a
   *   successful login claims it instead of discarding it; the configuration
   *   survives the full reload `reloadAfterAuthChange()` performs;
   * - a draft owned by one account is cleared when another account is active or
   *   when the session ends, so logging out and in as somebody else never reveals
   *   the previous account's build.
   *
   * Both branches also drop `editingBuildId`: an editing session must never survive
   * a change of owner.
   */
  useEffect(() => {
    if (!sessionKnown) return
    const builder = useBuilderStore.getState()
    if (builder.draftOwnerAccountId === null) {
      if (accountId) builder.claimDraft(accountId)
      return
    }
    if (builder.draftOwnerAccountId !== accountId) builder.startNewBuild()
  }, [accountId, sessionKnown])
  return null
}

function AuthModalHost() {
  const isOpen = useUIStore((s) => s.authModalOpen)
  const mode = useUIStore((s) => s.authModalMode)
  const close = useUIStore((s) => s.closeAuthModal)
  // Unmount the form on close: never retain typed passwords between modal sessions.
  if (!isOpen) return null
  return <AuthModal isOpen={true} onClose={close} defaultMode={mode} />
}

/**
 * A fullscreen error takes over the screen, so an authentication modal that was
 * already open — or that is opened programmatically afterwards — is closed through the
 * normal UI-store action instead of only being hidden. Otherwise the stale
 * `authModalOpen` flag would bring the modal back after the visitor leaves the error
 * page. `authModalOpen` is therefore part of the effect's dependencies.
 */
function FullscreenErrorModalGuard({ active }: { active: boolean }) {
  const isOpen = useUIStore((s) => s.authModalOpen)
  const closeAuthModal = useUIStore((s) => s.closeAuthModal)
  useEffect(() => { if (active && isOpen) closeAuthModal() }, [active, isOpen, closeAuthModal])
  return null
}

// Preserve the existing first-paint theme behavior: the saved theme is applied
// before React renders, the same way `index.html` does it before the splash paints.
if (typeof window !== 'undefined') applyStoredTheme()

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={appRouter()} />
    </QueryClientProvider>
  )
}

/**
 * The shell around every route.
 *
 * Everything that used to live inside `BrowserRouter` but outside `Routes` lives
 * here: the data router needs a route element to host the global scroll manager,
 * the always-mounted effects, the single `Toaster` and the single auth modal, and
 * they must stay mounted across navigation (so notifications survive a route
 * change) while keeping their router context (#3).
 */
function RootLayout() {
  // A fullscreen error page owns the screen: the always-mounted auth modal must not
  // cover the state it reports. The page registers itself while it is mounted.
  const [fullscreenErrors, setFullscreenErrors] = useState(0)
  const registerFullscreenError = useCallback((active: boolean) => {
    setFullscreenErrors((count) => Math.max(0, count + (active ? 1 : -1)))
  }, [])

  return (
    <>
      <RouteScrollManager />
      <AppStateEffects />
      <LangUpdater />
      <FullscreenErrorContext.Provider value={registerFullscreenError}>
        {/* The existing pages own their Header. Do not add a second global Header. */}
        <RouteErrorBoundary>
          <Outlet />
        </RouteErrorBoundary>
      </FullscreenErrorContext.Provider>
      <FullscreenErrorModalGuard active={fullscreenErrors > 0} />
      {fullscreenErrors === 0 && <AuthModalHost />}
      {/* One global notification surface: mounted once inside the router (the
          optional toast action navigates in-app) and outside every route, so it
          stays mounted during ordinary navigation. */}
      <Toaster />
    </>
  )
}

/**
 * Route table, unchanged in paths and components.
 *
 * The data router is required for `useBlocker`, which the product form uses to
 * protect unsaved changes (#3). `AdminGate` keeps its own `<Outlet />`, so the
 * admin routes stay nested exactly as before.
 */
const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/catalog', element: <CatalogPage /> },
      { path: '/builder', element: <BuilderPage /> },
      { path: '/cart', element: <CartPage /> },
      { path: '/products/:slug', element: <ProductPage /> },
      { path: '/account', element: <AccountPage /> },
      { path: '/account/reviews', element: <MyReviewsPage /> },
      { path: '/account/favorites', element: <FavoritesPage /> },
      { path: '/account/orders', element: <OrdersPage /> },
      { path: '/builds', element: <SavesPage /> },
      {
        path: '/admin',
        element: <AdminGate />,
        children: [
          { index: true, element: <Navigate to="/admin/products" replace /> },
          { path: 'products', element: <AdminProductsPage /> },
          { path: 'products/new', element: <AdminProductFormPage /> },
          { path: 'products/:productId/edit', element: <AdminProductFormPage /> },
          { path: 'users', element: <AdminUsersPage /> },
          { path: 'analytics', element: <AdminAnalyticsPage /> },
          { path: 'events', element: <AdminEventsPage /> },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
]

let appRouterInstance: ReturnType<typeof createBrowserRouter> | null = null

/**
 * The one data router of the application.
 *
 * Created on first use and then reused for the whole session: a router rebuilt on
 * every render would drop pending navigation state and re-run every blocker.
 */
export function appRouter() {
  appRouterInstance ??= createBrowserRouter(routes)
  return appRouterInstance
}

/**
 * Test-only seam.
 *
 * A mounted data router keeps its own history object, so a test that sets
 * `window.history` before mounting needs a fresh instance to observe that URL.
 * Production never calls this.
 */
export function resetAppRouter() { appRouterInstance = null }
