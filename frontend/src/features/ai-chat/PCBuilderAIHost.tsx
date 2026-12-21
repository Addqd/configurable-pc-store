import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { useLocation } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { selectSessionPhase, useAccountStore } from '../../stores/accountStore'
import { notifications } from '../../lib/notifications'
import { AIChatLauncher } from './AIChatLauncher'
import { AIChatPanel } from './AIChatPanel'
import { ProposalAcknowledgementBanner } from './ProposalAcknowledgementBanner'
import { useAIChatStore } from './aiChatStore'
import './aiChat.css'

const SCRIM_ENTER = { duration: 0.22, ease: 'easeOut' } as const
const SCRIM_EXIT = { duration: 0.16, ease: 'easeOut' } as const
const INSTANT = { duration: 0 } as const

/** Gap kept between the notification stack and the assistant widget. */
const TOAST_CLEARANCE_PX = 12
/** Fallback per card, used only where no layout can be measured (jsdom). */
const TOAST_FALLBACK_SLOT_PX = 88
const TOAST_FALLBACK_GAP_PX = 12

/**
 * Height the visible notification stack actually occupies, measured from the real
 * boxes of the Sonner toasts.
 *
 * A per-card constant is not enough: a card is 1–2 lines of text plus an optional
 * action row, so a fixed guess both overlaps tall cards and jumps when it changes.
 * The toasts are absolutely positioned inside the toaster list, therefore only the
 * cards themselves can be measured. Returns `null` when nothing can be measured.
 */
function measureNotificationStack(): number | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null
  const toasts = Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]')).filter(
    (element) => element.getAttribute('data-mounted') === 'true',
  )
  let top = Number.POSITIVE_INFINITY
  for (const element of toasts) {
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) continue
    top = Math.min(top, rect.top)
  }
  if (!Number.isFinite(top)) return null
  return Math.max(0, Math.round(window.innerHeight - top))
}

/**
 * Keeps the widget clear of the bottom-right notifications of the storefront.
 * The notification system keeps its approved coordinates; only the assistant moves.
 */
function useNotificationLift(count: number): number {
  const [measured, setMeasured] = useState<number | null>(null)

  useLayoutEffect(() => {
    if (count === 0) return
    const update = () => setMeasured(measureNotificationStack())
    update()
    // The card is mounted by the toaster after this commit, and its height settles
    // once its own enter transition finished: re-measure on the next frame and once
    // more when the stack has settled.
    const frame = requestAnimationFrame(update)
    const settleTimer = setTimeout(update, 260)
    let observer: ResizeObserver | undefined
    const list =
      typeof document === 'undefined'
        ? null
        : document.querySelector<HTMLElement>('ol.pc-notification-list')
    if (list && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(list)
    }
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settleTimer)
      observer?.disconnect()
    }
  }, [count])

  if (count === 0) return 0
  if (measured !== null) return measured + TOAST_CLEARANCE_PX
  return count * TOAST_FALLBACK_SLOT_PX + (count - 1) * TOAST_FALLBACK_GAP_PX + TOAST_CLEARANCE_PX
}

interface PCBuilderAIHostProps {
  /**
   * True on `/admin` routes and while a fullscreen error page owns the screen: the
   * assistant is not a storefront accessory, so it is not rendered there at all.
   * The conversation itself is kept and comes back when the visitor returns.
   */
  hidden?: boolean
}

/**
 * The single global mount point of PC Builder AI.
 *
 * It is mounted once inside `RootLayout`, outside `<Outlet />`, so the conversation
 * survives ordinary storefront navigation and one panel instance serves every page.
 * Nothing is rendered inside the individual pages, and no page knows about the chat.
 *
 * Overlap with the bottom-right Sonner Toaster is resolved here, inside the feature:
 * the widget is lifted by the height of the visible notification stack, so the
 * notification system keeps its approved coordinates.
 */
export function PCBuilderAIHost({ hidden = false }: PCBuilderAIHostProps) {
  const mode = useAIChatStore((state) => state.mode)
  const open = useAIChatStore((state) => state.open)
  const collapse = useAIChatStore((state) => state.collapse)
  const hydrateFor = useAIChatStore((state) => state.hydrateFor)
  const phase = useAccountStore(selectSessionPhase)
  const accountId = useAccountStore((state) => state.activeAccountId)
  const shouldReduceMotion = useReducedMotion()
  const visibleNotifications = useSyncExternalStore(notifications.subscribe, notifications.getVisible)
  const { pathname } = useLocation()
  /**
   * Pathname the chat was last evaluated against. Only a real change of the
   * application route closes the panel; query-string/hash-only updates,
   * rerenders, theme changes and streaming updates never touch it, and a
   * blocked or cancelled navigation never changes the location at all.
   */
  const lastPathnameRef = useRef(pathname)

  // A customer who followed a product card or an internal link (or used browser
  // Back/Forward) is now looking at the destination page: the visible panel must
  // not cover it. Closing is presentation-only — the conversation, its owner and
  // the unsent draft stay in the store, so reopening the chat shows it again.
  useEffect(() => {
    if (lastPathnameRef.current === pathname) return
    lastPathnameRef.current = pathname
    const state = useAIChatStore.getState()
    if (state.mode !== 'closed') state.close()
  }, [pathname])

  // The conversation is adopted only once the session phase is resolved, and only
  // for the account it belongs to; another owner's history is dropped, never shown.
  useEffect(() => {
    hydrateFor(phase, accountId ?? null)
  }, [phase, accountId, hydrateFor])

  // An expanded dialog is a temporary state of the storefront: leaving for a page
  // that has no assistant folds it back to the floating window, so returning never
  // pops a modal (and a scroll lock) the visitor did not ask for again.
  useEffect(() => {
    if (hidden && mode === 'expanded') collapse()
  }, [hidden, mode, collapse])

  const lift = useNotificationLift(visibleNotifications.length)

  if (hidden) return null

  const layerStyle = { '--pc-ai-lift': `${lift}px` } as CSSProperties

  return (
    <div className="pc-ai-layer" style={layerStyle} data-testid="ai-chat-host">
      <ProposalAcknowledgementBanner />
      <AnimatePresence>
        {mode === 'expanded' && (
          <motion.div
            key="pc-ai-scrim"
            className="pc-ai-scrim"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: shouldReduceMotion ? INSTANT : SCRIM_ENTER }}
            exit={{ opacity: 0, transition: shouldReduceMotion ? INSTANT : SCRIM_EXIT }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {mode === 'closed' ? (
          <AIChatLauncher key="pc-ai-launcher" onOpen={open} />
        ) : (
          <AIChatPanel key="pc-ai-panel" mode={mode} />
        )}
      </AnimatePresence>
    </div>
  )
}
