import { useTranslation } from 'react-i18next'
import { FiAlertTriangle } from 'react-icons/fi'
import { AnimatePresence, motion } from 'motion/react'
import { useDialogTitleId } from './admin/useDialogTitleId'
import { useOverlayMotion } from '../lib/modalMotion'

export interface DiscardChangesDialogProps {
  open: boolean
  title: string
  description: string
  /** Label of the safe action that keeps the draft. */
  stayLabel?: string
  /** Label of the destructive action that discards the draft. */
  discardLabel?: string
  /** Blocks both actions while a request owns the screen. */
  pending?: boolean
  onStay: () => void
  onDiscard: () => void
}

/**
 * The one discard-confirmation overlay for the customer-facing dialogs (#10).
 *
 * It is not a new modal system: the markup is the project's existing confirmation
 * pattern (`SavesPage` already renders exactly this overlay), factored out so the
 * review form and the builder save dialog do not grow two more copies of it. The
 * admin area keeps using `AdminDialog`, which owns focus trapping and dialog
 * stacking for nested confirmations.
 *
 * Accessibility: a labelled `alertdialog`, `autoFocus` on the safe action so a
 * stray Enter keeps the draft, and a backdrop click that behaves like «stay».
 * Animation is the approved storefront overlay pattern: the presence host stays
 * mounted, so a confirmed discard fades out instead of disappearing.
 */
export function DiscardChangesDialog({
  open,
  title,
  description,
  stayLabel,
  discardLabel,
  pending = false,
  onStay,
  onDiscard,
}: DiscardChangesDialogProps) {
  const { t } = useTranslation()
  const titleId = useDialogTitleId('discard-changes-dialog')
  const { enter, exit, shift } = useOverlayMotion()
  return (
    <AnimatePresence>
      {open ? (
        <div
          key="discard-changes-dialog"
          className="fixed inset-0 z-[130] flex items-center justify-center p-4"
          onMouseDown={(event) => {
            // A click on the backdrop is «stay», never a silent discard.
            if (event.target === event.currentTarget && !pending) onStay()
          }}
        >
          <motion.div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-black/60"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: enter }}
            exit={{ opacity: 0, transition: exit }}
          />
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="relative w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl"
            initial={{ opacity: 0, y: shift }}
            animate={{ opacity: 1, y: 0, transition: enter }}
            exit={{ opacity: 0, y: shift, transition: exit }}
          >
            <h2 id={titleId} className="mb-3 flex items-center gap-2 text-lg font-bold text-text-primary">
              <FiAlertTriangle className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
              {title}
            </h2>
            <p className="mb-5 text-sm text-text-muted">{description}</p>
            <div className="flex flex-wrap justify-end gap-3">
              <button
                type="button"
                autoFocus
                disabled={pending}
                onClick={onStay}
                className="rounded-lg border border-border px-4 py-2 text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {stayLabel ?? t('common.unsaved_stay')}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={onDiscard}
                className="rounded-lg bg-red-600 px-4 py-2 font-semibold text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {discardLabel ?? t('common.unsaved_discard')}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  )
}
