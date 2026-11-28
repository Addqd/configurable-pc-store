import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FiX } from 'react-icons/fi'
import './DemoInfoModal.css'

/** Elements that can receive keyboard focus inside the dialog, in DOM order. */
const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

interface DemoInfoModalProps {
  /** `footer.*` key of the clicked entry — its translation becomes the heading. */
  titleKey: string | null
  onClose: () => void
}

/**
 * One informational modal shared by every non-navigating footer entry: the
 * heading follows the clicked entry, the explanation never changes. Rendered
 * only while a `titleKey` is selected, so one dialog exists at a time.
 */
export function DemoInfoModal({ titleKey, onClose }: DemoInfoModalProps) {
  return titleKey ? <DemoInfoDialog titleKey={titleKey} onClose={onClose} /> : null
}

function DemoInfoDialog({ titleKey, onClose }: { titleKey: string; onClose: () => void }) {
  const { t } = useTranslation()
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useEffect(() => {
    const focusedBeforeOpen = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()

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
      document.body.style.overflow = originalOverflow
      document.removeEventListener('keydown', handleKeyDown)
      // The entry that opened the modal gets the keyboard focus back.
      focusedBeforeOpen?.focus()
    }
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center overflow-y-auto bg-slate-900/30 p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="pc-demo-modal relative w-full max-w-[834px] overflow-hidden rounded-[18px] border border-border shadow-[0_18px_50px_rgba(0,0,0,0.28)] focus:outline-none"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t('demo_info.close')}
          className="absolute right-[23px] top-[29px] flex h-10 w-10 items-center justify-center text-text-secondary transition-colors hover:text-text-primary"
        >
          <FiX className="h-[38px] w-[38px]" />
        </button>

        <div className="px-12 pt-[30px] pb-[46px]">
          <h2
            id={titleId}
            className="pr-[64px] text-[34px] font-bold leading-[40px] text-text-primary"
          >
            {t(titleKey)}
          </h2>
          <p className="mt-[40px] text-[20px] leading-[29px] text-text-primary">{t('demo_info.body_1')}</p>
          <p className="mt-[29px] text-[20px] leading-[29px] text-text-primary">{t('demo_info.body_2')}</p>
        </div>
        <div className="border-t border-border px-12 pt-[28px] pb-[30px]">
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onClose}
              className="pc-primary-button h-16 w-[218px] rounded-lg text-[20px] font-semibold"
            >
              {t('demo_info.confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
