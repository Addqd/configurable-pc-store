import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useThemeStore } from '../stores/themeStore'
import { useAccountStore } from '../stores/accountStore'
import { useBuilderStore } from '../stores/builderStore'
import { useUIStore } from '../stores/uiStore'
import { AuthModal } from '../components/AuthModal'
import { Toaster } from '../components/ui/sonner'
import { RouteScrollManager } from '../navigation/RouteScrollManager'
import { RouteErrorBoundary } from '../components/error/ErrorBoundary'
import { FullscreenErrorContext } from '../components/error/fullscreenErrorContext'
import { AmbientBackground } from '../components/ambient/AmbientBackground'
import { PCBuilderAIHost } from '../features/ai-chat/PCBuilderAIHost'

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
  // The host stays mounted and the modal owns its presence: the form is still
  // removed on close (`AuthModal` unmounts it once its exit animation ends), so a
  // later session always starts from empty fields instead of a retained password.
  return <AuthModal isOpen={isOpen} onClose={close} defaultMode={mode} />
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

/**
 * The shell around every route.
 *
 * Everything that used to live inside `BrowserRouter` but outside `Routes` lives
 * here: the data router needs a route element to host the global scroll manager,
 * the always-mounted effects, the single `Toaster` and the single auth modal, and
 * they must stay mounted across navigation (so notifications survive a route
 * change) while keeping their router context (#3).
 *
 * The ambient background is mounted here for the same reason: this element stays
 * mounted across ordinary storefront navigation, so its breathing and colour
 * timelines run continuously instead of restarting on every page change. It is
 * suspended (hidden and paused, never rebuilt) while a fullscreen error page owns
 * the screen and on the admin routes, which have an opaque surface of their own.
 * The light theme has no ambient background at all: the component hides itself and
 * pauses its own timelines from the theme store, so it is never visible or working
 * there.
 */
export function RootLayout() {
  // A fullscreen error page owns the screen: the always-mounted auth modal must not
  // cover the state it reports. The page registers itself while it is mounted.
  const [fullscreenErrors, setFullscreenErrors] = useState(0)
  const registerFullscreenError = useCallback((active: boolean) => {
    setFullscreenErrors((count) => Math.max(0, count + (active ? 1 : -1)))
  }, [])
  const { pathname } = useLocation()
  const administrativeRoute = pathname === '/admin' || pathname.startsWith('/admin/')

  return (
    <>
      <RouteScrollManager />
      <AppStateEffects />
      <LangUpdater />
      <AmbientBackground suspended={fullscreenErrors > 0 || administrativeRoute} />
      <FullscreenErrorContext.Provider value={registerFullscreenError}>
        {/* The existing pages own their Header. Do not add a second global Header. */}
        <RouteErrorBoundary>
          <Outlet />
        </RouteErrorBoundary>
      </FullscreenErrorContext.Provider>
      <FullscreenErrorModalGuard active={fullscreenErrors > 0} />
      {fullscreenErrors === 0 && <AuthModalHost />}
      {/* One global PC Builder AI host: mounted once, outside every route, so one
          conversation survives ordinary storefront navigation. It is not rendered
          on the admin routes, which have their own chrome, nor while a fullscreen
          error page owns the screen. */}
      <PCBuilderAIHost hidden={fullscreenErrors > 0 || administrativeRoute} />
      {/* One global notification surface: mounted once inside the router (the
          optional toast action navigates in-app) and outside every route, so it
          stays mounted during ordinary navigation. */}
      <Toaster />
    </>
  )
}
