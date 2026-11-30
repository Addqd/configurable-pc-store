import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Toaster as SonnerToaster, toast } from 'sonner'
import { useThemeStore } from '../../stores/themeStore'
import { MAX_VISIBLE_NOTIFICATIONS, notifications } from '../../lib/notifications'
import { NotificationToast } from '../notifications/NotificationToast'
import '../notifications/notifications.css'

/**
 * The single global Toaster of the application.
 *
 * Sonner is only the renderer here: the notification lifecycle (queue, the one
 * deadline per notification, dismissal, exit retention and session isolation)
 * lives in `lib/notifications.ts` and is authoritative. Every toast is created
 * through Sonner's documented custom-toast API with `duration: Infinity`, so
 * Sonner never runs an automatic dismissal of its own next to the shared
 * countdown, and with `dismissible: false` so a swipe cannot remove a card behind
 * the lifecycle's back either. The custom close button of the card is the manual
 * dismissal, and `toast.dismiss(id)` is the exit animation the lifecycle requests
 * at the deadline.
 *
 * The list is expanded (`expand`) instead of the collapsed overlapping stack, so
 * up to three cards are fully readable; anything beyond that waits in the FIFO
 * queue of the lifecycle and is mounted only when a slot frees up. The hotkey is
 * disabled: the toaster must not add a new keyboard interaction or focus target,
 * and it stays below every modal scrim (see `notifications.css`).
 */
export function Toaster() {
  const isDark = useThemeStore((state) => state.isDark)
  const { t } = useTranslation()
  const visible = useSyncExternalStore(notifications.subscribe, notifications.getVisible)
  // Ids of the toasts this renderer has already created, so a state update never
  // creates the same toast twice and never dismisses one twice.
  const created = useRef(new Set<string>())

  // Real teardown of the subsystem when the Toaster is unmounted: animation
  // frames, scheduled callbacks, records, Sonner toasts and subscriptions.
  // Setup/cleanup are symmetric, so a StrictMode double invoke only re-registers
  // the same (empty) runtime.
  useEffect(() => notifications.watchEnvironment(), [])

  useEffect(() => {
    // The lifecycle decides when a card exits; this renderer only obeys.
    return notifications.onDismiss((id) => {
      if (!created.current.delete(id)) return
      toast.dismiss(id)
    })
  }, [])

  useEffect(() => {
    const active = new Set(visible.map((item) => item.id))
    for (const item of visible) {
      // An entry that is already exiting needs no new toast: it is on its way out.
      if (item.phase === 'exiting' || created.current.has(item.id)) continue
      created.current.add(item.id)
      const id = item.id
      toast.custom(() => <NotificationToast notificationId={id} />, {
        id,
        duration: Infinity,
        dismissible: false,
        closeButton: false,
        unstyled: true,
      })
    }
    // A record that left the store without an exit request (session invalidation)
    // still has to remove its Sonner toast.
    for (const id of [...created.current]) {
      if (active.has(id)) continue
      created.current.delete(id)
      toast.dismiss(id)
    }
  }, [visible])

  useEffect(() => () => {
    // Unmount: remove every toast this renderer created and forget its ids.
    const ids = [...created.current]
    created.current.clear()
    ids.forEach((id) => toast.dismiss(id))
  }, [])

  return (
    <SonnerToaster
      theme={isDark ? 'dark' : 'light'}
      position="bottom-right"
      offset={{ right: 24, bottom: 24 }}
      gap={12}
      visibleToasts={MAX_VISIBLE_NOTIFICATIONS}
      expand
      duration={Infinity}
      hotkey={[]}
      swipeDirections={[]}
      closeButton={false}
      containerAriaLabel={t('notifications.region')}
      className="pc-notification-list"
      toastOptions={{ unstyled: true, duration: Infinity, closeButton: false }}
    />
  )
}
