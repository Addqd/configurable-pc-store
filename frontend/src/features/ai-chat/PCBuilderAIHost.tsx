import { useEffect, useSyncExternalStore, type CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { selectSessionPhase, useAccountStore } from '../../stores/accountStore'
import { notifications } from '../../lib/notifications'
import { AIChatLauncher } from './AIChatLauncher'
import { AIChatPanel } from './AIChatPanel'
import { useAIChatStore } from './aiChatStore'
import './aiChat.css'

const SCRIM_ENTER = { duration: 0.22, ease: 'easeOut' } as const
const SCRIM_EXIT = { duration: 0.16, ease: 'easeOut' } as const
const INSTANT = { duration: 0 } as const

/**
 * Vertical room the notification stack of the storefront needs per card, plus the
 * 12px gap between cards of the global Toaster. Used only to keep the assistant
 * clear of the bottom-right notifications; the notification system itself is not
 * changed in any way.
 */
const TOAST_SLOT_PX = 88
const TOAST_GAP_PX = 12
const TOAST_CLEARANCE_PX = 12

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
  const hydrateFor = useAIChatStore((state) => state.hydrateFor)
  const phase = useAccountStore(selectSessionPhase)
  const accountId = useAccountStore((state) => state.activeAccountId)
  const shouldReduceMotion = useReducedMotion()
  const visibleNotifications = useSyncExternalStore(notifications.subscribe, notifications.getVisible)

  // The conversation is adopted only once the session phase is resolved, and only
  // for the account it belongs to; another owner's history is dropped, never shown.
  useEffect(() => {
    hydrateFor(phase, accountId ?? null)
  }, [phase, accountId, hydrateFor])

  const lift =
    visibleNotifications.length === 0
      ? 0
      : visibleNotifications.length * TOAST_SLOT_PX +
        (visibleNotifications.length - 1) * TOAST_GAP_PX +
        TOAST_CLEARANCE_PX

  if (hidden) return null

  const layerStyle = { '--pc-ai-lift': `${lift}px` } as CSSProperties

  return (
    <div className="pc-ai-layer" style={layerStyle} data-testid="ai-chat-host">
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
