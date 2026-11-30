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
 * the optional navigation action, the variant icon and the remaining time of the
 * one deadline that also dismisses it. The card owns no timer and never changes
 * that deadline: hovering it or moving keyboard focus inside it does not delay
 * the dismissal.
 *
 * While the card is exiting, its record is still in the store (the lifecycle
 * keeps the last snapshot for the documented exit duration), so the content stays
 * readable until Sonner removes the element instead of turning blank.
 */
export function NotificationToast({ notificationId }: { notificationId: string }) {
  const { t } = useTranslation()
  const view = useSyncExternalStore(
    notifications.subscribe,
    useCallback(() => findView(notificationId), [notificationId]),
  )

  if (!view) return null

  const Icon = ICONS[view.variant]

  return (
    <div
      className={`pc-notification pc-notification--${view.variant}`}
      data-testid="pc-notification"
      data-variant={view.variant}
      // Errors are announced assertively; every other variant is announced by
      // the polite live region of the toast list. Neither steals focus.
      role={view.variant === 'error' ? 'alert' : 'status'}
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
