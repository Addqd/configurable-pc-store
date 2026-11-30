import { useCallback, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FiAlertTriangle, FiCheckCircle, FiInfo, FiX, FiXCircle } from 'react-icons/fi'
import { notifications, type NotificationVariant, type NotificationView } from '../../lib/notifications'
import './notifications.css'

const ICONS: Record<NotificationVariant, typeof FiCheckCircle> = {
  success: FiCheckCircle,
  error: FiXCircle,
  info: FiInfo,
  warning: FiAlertTriangle,
}

const findView = (id: string): NotificationView | undefined =>
  notifications.getVisible().find((item) => item.id === id)

/**
 * The one presentation of a notification.
 *
 * Everything it shows comes from the shared lifecycle: the localized message,
 * the optional navigation action, the variant icon and — most importantly — the
 * remaining time, which is also what dismisses the notification. Hovering the
 * card or moving keyboard focus inside it pauses that countdown; the card never
 * owns a timer of its own.
 */
export function NotificationToast({ notificationId }: { notificationId: string }) {
  const { t } = useTranslation()
  const view = useSyncExternalStore(
    notifications.subscribe,
    useCallback(() => findView(notificationId), [notificationId]),
  )

  if (!view) return null

  const Icon = ICONS[view.variant]
  const pause = (source: string) => notifications.setPause(view.id, source, true)
  const resume = (source: string) => notifications.setPause(view.id, source, false)

  return (
    <div
      className={`pc-notification pc-notification--${view.variant}`}
      data-testid="pc-notification"
      data-variant={view.variant}
      data-paused={view.paused ? 'true' : 'false'}
      // Errors are announced assertively; every other variant is announced by
      // the polite live region of the toast list. Neither steals focus.
      role={view.variant === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => pause('hover')}
      onMouseLeave={() => resume('hover')}
      onFocus={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        pause('focus')
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        resume('focus')
      }}
    >
      <span className="pc-notification__icon" aria-hidden="true"><Icon /></span>
      <div className="pc-notification__content">
        <p className="pc-notification__message">{t(view.messageKey, view.values)}</p>
        {view.action && (
          <Link
            to={view.action.to}
            className="pc-notification__action"
            onClick={() => notifications.dismiss(view.id)}
          >
            {t(view.action.labelKey)}
          </Link>
        )}
      </div>
      <button
        type="button"
        className="pc-notification__close"
        aria-label={t('notifications.close')}
        onClick={() => notifications.dismiss(view.id)}
      >
        <FiX aria-hidden="true" />
      </button>
      <span className="pc-notification__track" aria-hidden="true">
        <span
          className="pc-notification__progress"
          data-testid="pc-notification-progress"
          style={{ transform: `scaleX(${view.progress})` }}
        />
      </span>
    </div>
  )
}
