import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
// Local Fontsource files only: the confirmation owns its display typography
// (Tektur heading, Inter for every other string) and never changes the
// storefront's global font stack. These are the same definitions the approved
// favorites and reviews pages use.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import type { Order } from '../stores/cartStore'
import { useFormatPrice } from '../utils/useFormatPrice'
import './OrderSuccessModal.css'

/** Elements that can receive keyboard focus inside the dialog, in DOM order. */
const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Opening is the calmer half: a 220ms ease-out fade with a short rise. */
const ENTER_TRANSITION = { duration: 0.22, ease: 'easeOut' } as const
/** Closing answers the click quicker: the same movement in 160ms. */
const EXIT_TRANSITION = { duration: 0.16, ease: 'easeOut' } as const
/** Reduced motion: no travel and no timed fade, the dialog simply appears. */
const INSTANT_TRANSITION = { duration: 0 } as const
/** Vertical travel of the panel in pixels; dropped when motion is reduced. */
const PANEL_SHIFT = 8

export interface OrderSuccessModalProps {
  /** Confirmed server order, or `null` while there is nothing to confirm. */
  order: Order | null
  /**
   * The stored confirmation was invalidated by a session change instead of being
   * dismissed by the customer. The dialog then unmounts immediately: private order
   * data must never outlive the session that owned it, not even for the duration of
   * an exit animation.
   */
  revoked?: boolean
  onClose: () => void
}

/** The store's order-number format is six digits with leading zeroes. */
const orderNumber = (id: number) => String(id).padStart(6, '0')

/**
 * The one purchase confirmation of the storefront.
 *
 * Both purchase paths (direct buy and cart checkout) end here: the dialog is
 * driven by the confirmed server order only, so it can never show a locally
 * calculated price, a locally counted quantity or a failed purchase. Closing it
 * runs the same exit convention as the other storefront dialogs and does nothing
 * else: no navigation, no request, no change to the order.
 */
export function OrderSuccessModal({ order, revoked = false, onClose }: OrderSuccessModalProps) {
  // A revoked confirmation is not a dismissal: nothing was closed, so nothing may be
  // animated out. Returning before `AnimatePresence` unmounts the dialog — its order
  // details, focus trap, key listener and scroll lock — in the same commit.
  if (revoked) return null
  return (
    <AnimatePresence>
      {order ? <OrderSuccessDialog key="order-success-modal" order={order} onClose={onClose} /> : null}
    </AnimatePresence>
  )
}

function OrderSuccessDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const shouldReduceMotion = useReducedMotion()
  const enter = shouldReduceMotion ? INSTANT_TRANSITION : ENTER_TRANSITION
  const exit = shouldReduceMotion ? INSTANT_TRANSITION : EXIT_TRANSITION
  const shift = shouldReduceMotion ? 0 : PANEL_SHIFT

  useEffect(() => {
    const focusedBeforeOpen = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // The scroll lock and the reserved scrollbar gutter stay in place until the
    // dialog has finished its exit animation and React unmounts this component.
    const root = document.documentElement
    const previousBodyOverflow = document.body.style.overflow
    const previousGutter = root.style.scrollbarGutter
    // A classic scrollbar occupies layout width; hiding it would widen the page
    // and shift every centred block. Reserving the gutter keeps the geometry.
    // Overlay scrollbars report no lost width and need no reservation.
    const reservesGutter = root.clientWidth > 0 && window.innerWidth - root.clientWidth > 0
    document.body.style.overflow = 'hidden'
    if (reservesGutter) root.style.scrollbarGutter = 'stable'
    // `preventScroll` keeps the dialog from being scrolled into view.
    dialogRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      // Keep Tab inside the dialog: wrap from the last control to the first and back.
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => element.getClientRects().length > 0)
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === dialogRef.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || active === dialogRef.current)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousBodyOverflow
      if (reservesGutter) root.style.scrollbarGutter = previousGutter
      document.removeEventListener('keydown', handleKeyDown)
      // The element that opened the dialog gets the keyboard focus back, without
      // the browser scrolling the page to reach it.
      focusedBeforeOpen?.focus({ preventScroll: true })
    }
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center overflow-y-auto p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <motion.div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-slate-900/30"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: enter }}
        exit={{ opacity: 0, transition: exit }}
      />
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="pc-order-success-modal relative w-full max-w-[512px] rounded-xl border border-border px-8 pt-8 pb-9 text-center shadow-[0_12px_36px_var(--color-shadow-md)] focus:outline-none"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ opacity: 0, y: shift, transition: exit }}
      >
        <svg
          aria-hidden="true"
          className="pc-order-success-modal__icon mx-auto block h-16 w-16"
          viewBox="0 0 64 64"
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
        >
          <circle cx="32" cy="32" r="29" />
          <path d="M21.5 33.5 28.5 41 42.5 25.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h2 id={titleId} className="pc-order-success-modal__title mt-3.5">{t('order_confirmation.title')}</h2>
        <p id={descriptionId} className="pc-order-success-modal__text mt-7">
          {t('order_confirmation.description', {
            order: orderNumber(order.id),
            count: order.itemCount,
            total: formatPrice(order.total),
          })}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="pc-primary-button pc-hover-primary mt-9 inline-flex h-14 min-w-[240px] items-center justify-center rounded-xl px-8 text-base font-semibold"
        >
          {t('order_confirmation.close')}
        </button>
      </motion.div>
    </div>
  )
}
