import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FiX } from 'react-icons/fi'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import './DemoInfoModal.css'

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

interface DemoInfoModalProps {
  /** `footer.*` key of the clicked entry — its translation becomes the heading. */
  titleKey: string | null
  onClose: () => void
}

/**
 * One informational modal shared by every non-navigating footer entry: the
 * heading follows the clicked entry, the explanation never changes.
 *
 * `AnimatePresence` stays mounted for the whole lifetime of the footer and only
 * its keyed child is conditional, so closing runs the exit animation first and
 * React removes the dialog afterwards. One dialog therefore exists at a time,
 * and reopening while the exit is still running resumes the same instance
 * instead of stacking a second one.
 */
export function DemoInfoModal({ titleKey, onClose }: DemoInfoModalProps) {
  return (
    <AnimatePresence>
      {titleKey ? <DemoInfoDialog key="demo-info-modal" titleKey={titleKey} onClose={onClose} /> : null}
    </AnimatePresence>
  )
}

function DemoInfoDialog({ titleKey, onClose }: { titleKey: string; onClose: () => void }) {
  const { t } = useTranslation()
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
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
    // Overlay scrollbars report no lost width and need no reservation, where
    // forcing one would itself introduce a shift.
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
      // The entry that opened the modal gets the keyboard focus back, without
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
        tabIndex={-1}
        className="pc-demo-modal relative w-full max-w-[641.54px] overflow-hidden rounded-[13.85px] border border-border shadow-[0_13.85px_38.46px_rgba(0,0,0,0.28)] focus:outline-none"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ opacity: 0, y: shift, transition: exit }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t('demo_info.close')}
          className="absolute right-[17.69px] top-[22.31px] flex h-[30.77px] w-[30.77px] items-center justify-center text-text-secondary transition-colors hover:text-text-primary"
        >
          <FiX className="h-[29.23px] w-[29.23px]" />
        </button>

        <div className="px-[36.92px] pt-[23.08px] pb-[35.38px]">
          <h2
            id={titleId}
            className="pr-[49.23px] text-[26.15px] font-bold leading-[30.77px] text-text-primary"
          >
            {t(titleKey)}
          </h2>
          <p className="mt-[30.77px] text-[15.38px] leading-[22.31px] text-text-primary">{t('demo_info.body_1')}</p>
          <p className="mt-[22.31px] text-[15.38px] leading-[22.31px] text-text-primary">{t('demo_info.body_2')}</p>
        </div>
        <div className="border-t border-border px-[36.92px] pt-[21.54px] pb-[23.08px]">
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onClose}
              className="pc-primary-button h-[49.23px] w-[167.69px] rounded-[6.15px] text-[15.38px] font-semibold"
            >
              {t('demo_info.confirm')}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  )
}
