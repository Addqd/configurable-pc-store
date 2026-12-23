import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { useDialogTitleId } from '../../components/admin/useDialogTitleId'
import { useOverlayMotion } from '../../lib/modalMotion'

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  description?: string
  children?: ReactNode
  cancelLabel: string
  confirmLabel: string
  tone?: 'primary' | 'danger'
  busy?: boolean
  wide?: boolean
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Centred confirmation dialog following the existing storefront pattern
 * (`DiscardChangesDialog` / Builder confirmation dialogs): dimmed backdrop,
 * 220/160 ms fade with an 8 px rise, theme tokens, safe cancel default, Tab
 * focus trap, Escape to cancel and focus restoration. Rendered through a portal
 * so it stacks at the storefront modal level above the chat layer.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  cancelLabel,
  confirmLabel,
  tone = 'primary',
  busy = false,
  wide = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const titleId = useDialogTitleId('ai-confirm-dialog')
  const { enter, exit, shift } = useOverlayMotion()
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const busyRef = useRef(busy)
  const onCancelRef = useRef(onCancel)
  useEffect(() => {
    busyRef.current = busy
    onCancelRef.current = onCancel
  }, [busy, onCancel])

  useEffect(() => {
    if (!open) return
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    cancelRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!busyRef.current) onCancelRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (!dialog) return
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.getClientRects().length > 0,
      )
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) {
        event.preventDefault()
        return
      }
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      const opener = openerRef.current
      if (opener && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [open])

  const handleCancel = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  if (typeof document === 'undefined') return null

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          key="ai-confirm-dialog"
          className="pc-ai-dialog fixed inset-0 z-[130] flex items-center justify-center p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) handleCancel()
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
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? `${titleId}-desc` : undefined}
            className={`relative max-h-[calc(100dvh-32px)] w-full ${wide ? 'max-w-lg' : 'max-w-sm'} overflow-y-auto rounded-xl border border-border bg-surface p-6 shadow-xl`}
            initial={{ opacity: 0, y: shift }}
            animate={{ opacity: 1, y: 0, transition: enter }}
            exit={{ opacity: 0, y: shift, transition: exit }}
          >
            <h2 id={titleId} className="mb-2 text-lg font-bold text-text-primary">
              {title}
            </h2>
            {description && (
              <p id={`${titleId}-desc`} className="mb-4 text-sm leading-relaxed text-text-muted">
                {description}
              </p>
            )}
            {children}
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button
                ref={cancelRef}
                type="button"
                disabled={busy}
                onClick={onCancel}
                className="rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onConfirm}
                className={`rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  tone === 'danger'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-primary hover:bg-primary-hover dark:text-[#08090C]'
                }`}
              >
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}
