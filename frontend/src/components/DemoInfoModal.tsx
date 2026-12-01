import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FiX } from 'react-icons/fi'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
// Local Fontsource files only: the modal owns its display typography (Tektur
// heading, Inter body) and never changes the storefront's global font stack.
// These are the same definitions the order confirmation and error pages use.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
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
  /** Whether the dialog is shown; every footer placeholder entry opens this one modal. */
  open: boolean
  onClose: () => void
}

/**
 * One informational modal shared by every non-navigating footer entry.
 *
 * The heading is fixed: the modal explains the demonstration project itself, so
 * the clicked footer entry no longer decides the title, and every entry opens the
 * same dialog. The copy lives in `demo_info.*` as six paragraphs; the two emphasised
 * passages are rendered as real `<strong>` elements, never as injected HTML.
 *
 * `AnimatePresence` stays mounted for the whole lifetime of the footer and only its
 * keyed child is conditional, so closing runs the exit animation first and React
 * removes the dialog afterwards. One dialog therefore exists at a time, and reopening
 * while the exit is still running resumes the same instance instead of stacking a
 * second one.
 */
export function DemoInfoModal({ open, onClose }: DemoInfoModalProps) {
  return (
    <AnimatePresence>
      {open ? <DemoInfoDialog key="demo-info-modal" onClose={onClose} /> : null}
    </AnimatePresence>
  )
}

function DemoInfoDialog({ onClose }: { onClose: () => void }) {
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
      {/* Moderately larger than the first approved frame (≈720px instead of ≈642px) so
          six paragraphs stay readable; the body scrolls while the heading and the
          controls keep their place. No scaling transform is used. */}
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="pc-demo-modal relative flex max-h-[min(720px,calc(100dvh-64px))] w-full max-w-[720px] flex-col overflow-hidden rounded-[13.85px] border border-border shadow-[0_13.85px_38.46px_rgba(0,0,0,0.28)] focus:outline-none"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ opacity: 0, y: shift, transition: exit }}
      >
        <div className="flex items-start justify-between gap-4 px-[36.92px] pt-[23.08px]">
          <h2
            id={titleId}
            className="pc-demo-modal__title text-[26.15px] font-bold leading-[30.77px] text-text-primary"
          >
            {t('demo_info.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('demo_info.close')}
            className="mt-[6.15px] flex h-[30.77px] w-[30.77px] shrink-0 items-center justify-center text-text-secondary transition-colors hover:text-text-primary"
          >
            <FiX className="h-[29.23px] w-[29.23px]" />
          </button>
        </div>

        {/* The only scrollable region: the heading and the confirmation band below
            never leave the viewport, and `overscroll-contain` keeps the page behind
            the dialog still. A stable gutter inside the body avoids a layout jump
            when the scrollbar appears. */}
        <div
          className="pc-demo-modal__body min-h-0 flex-1 overflow-y-auto overscroll-contain px-[36.92px] pb-[28px] pt-[26px] [scrollbar-gutter:stable]"
        >
          <div className="space-y-[18px] text-[16px] leading-[24px] text-text-primary">
            <p>{t('demo_info.p1')}</p>
            <p>{t('demo_info.p2')}</p>
            <p>
              <strong className="pc-demo-modal__strong">{t('demo_info.p3_bold')}</strong>{' '}
              {t('demo_info.p3_rest')}
            </p>
            <p>{t('demo_info.p4')}</p>
            <p>{t('demo_info.p5')}</p>
            <p>
              <strong className="pc-demo-modal__strong">{t('demo_info.p6_bold')}</strong>
              {t('demo_info.p6_rest')}
            </p>
          </div>
        </div>

        <div className="shrink-0 border-t border-border px-[36.92px] pt-[21.54px] pb-[23.08px]">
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
