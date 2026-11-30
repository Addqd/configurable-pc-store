import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Toaster as SonnerToaster, toast } from 'sonner'
import { useThemeStore } from '../../stores/themeStore'
import {
  MAX_VISIBLE_NOTIFICATIONS, NOTIFICATION_DURATION_MS, notifications,
} from '../../lib/notifications'
import { NotificationToast } from '../notifications/NotificationToast'
import '../notifications/notifications.css'

/**
 * The single global Toaster of the application.
 *
 * Sonner is only the renderer here: the notification lifecycle (queue, the one
 * countdown per notification, pausing, dismissal) lives in `lib/notifications.ts`
 * and is authoritative. Every toast is created through Sonner's documented
 * custom-toast API with `duration: Infinity`, so Sonner never runs an automatic
 * dismissal of its own next to the shared countdown, and with
 * `dismissible: false` so a swipe cannot remove a card behind the lifecycle's
 * back either. The custom close button of the card is the manual dismissal.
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
  // creates the same toast twice.
  const created = useRef(new Set<string>())

  useEffect(() => notifications.watchEnvironment(), [])

  useEffect(() => {
    const active = new Set(visible.map((item) => item.id))
    for (const item of visible) {
      if (created.current.has(item.id)) continue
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
    for (const id of [...created.current]) {
      if (active.has(id)) continue
      created.current.delete(id)
      toast.dismiss(id)
    }
  }, [visible])

  return (
    <SonnerToaster
      theme={isDark ? 'dark' : 'light'}
      position="bottom-right"
      offset={{ right: 24, bottom: 24 }}
      gap={12}
      visibleToasts={MAX_VISIBLE_NOTIFICATIONS}
      expand
      duration={NOTIFICATION_DURATION_MS}
      hotkey={[]}
      swipeDirections={[]}
      closeButton={false}
      containerAriaLabel={t('notifications.region')}
      className="pc-notification-list"
      toastOptions={{ unstyled: true, duration: Infinity, closeButton: false }}
    />
  )
}
