import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import { FiX } from 'react-icons/fi'
import { motion } from 'motion/react'
import { DiscardChangesDialog } from './DiscardChangesDialog'
import { isDraftDirty } from '../utils/draftComparison'
import { useOverlayMotion } from '../lib/modalMotion'

export interface NewReview {
  author: string
  rating: number
  text: string
}

interface ReviewFormProps {
  onSubmit: (review: NewReview) => void | Promise<void>
  onClose: () => void
  initialReview?: NewReview
}

export function ReviewForm({ onSubmit, onClose, initialReview }: ReviewFormProps) {
  const { t } = useTranslation()
  const { enter, exit, shift } = useOverlayMotion()
  const [author, setAuthor] = useState(initialReview?.author ?? '')
  const [rating, setRating] = useState(initialReview?.rating ?? 5)
  const [text, setText] = useState(initialReview?.text ?? '')
  const [error, setError] = useState('')
  // #25: a synchronous lock, not a rendered `disabled` attribute — two clicks in
  // the same tick both read the same stale prop, but only one can win a ref.
  const submittingRef = useRef(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)
  const modal = useRef<HTMLDivElement>(null)
  /** Open state of the discard confirmation (#10). */
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  /**
   * Baseline of this form: the review being edited, or the initial empty rating
   * with an unfilled text.
   */
  const initialDraft = {
    author: initialReview?.author ?? '',
    rating: initialReview?.rating ?? 5,
    text: initialReview?.text ?? '',
  }
  const currentDraft = { author, rating, text }
  /**
   * Whether closing now would lose typed content (#10).
   *
   * Only the actual draft is compared: the name of a customer-owned review is
   * read-only, and the error message is not part of what the user wrote. Text is
   * trimmed because the save trims it too, so writing a trailing space is not a
   * change.
   */
  const isDirty = isDraftDirty(
    initialDraft,
    currentDraft,
    {
      author: (value: string) => value.trim(),
      text: (value: string) => value.trim(),
    },
  )

  /**
   * The single dismissal entry point (#10).
   *
   * Inert while a submission is pending, asks for confirmation when the draft
   * differs, and closes straight away when there is nothing to lose.
   */
  const requestClose = () => {
    if (submittingRef.current) return
    // A confirmation already on screen must not stack a second one.
    if (confirmDiscard) return
    if (isDirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  /** Keeps the draft: only the confirmation closes. */
  const stayEditing = () => {
    setConfirmDiscard(false)
    // Focus returns to the field the user was writing in.
    if (nameInput.current && !initialReview) nameInput.current.focus()
  }

  /** Confirmed discard: the draft is dropped and the form closes once. */
  const discardAndClose = () => {
    if (submittingRef.current) return
    setConfirmDiscard(false)
    onClose()
  }

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    nameInput.current?.focus()
    return () => previous?.focus()
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      requestClose()
    } else if (event.key === 'Tab') {
      const elements = modal.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled])')
      if (!elements?.length) return
      const first = elements[0]
      const last = elements[elements.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const name = author.trim()
    const body = text.trim()
    // Validation runs before the lock is taken, so an input error can never leave
    // the form permanently busy.
    if (!name || !body) {
      setError(t('reviews.text_required'))
      return
    }
    if (submittingRef.current) return
    submittingRef.current = true
    setIsSubmitting(true)
    setError('')
    try {
      // `onSubmit` must stay awaited: a rejected promise is the only signal that
      // the review was not stored, and closing on rejection would be a false success.
      await Promise.resolve(onSubmit({ author: name, rating, text: body }))
      // A confirmed submission is not an unsaved draft: close without a warning.
      onClose()
    } catch {
      // The typed text and the chosen rating stay exactly as they were.
      setError(t('common.load_error'))
    } finally {
      submittingRef.current = false
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !confirmDiscard) requestClose() }}
      onKeyDown={handleKeyDown}
    >
      <motion.div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-black/60"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: enter }}
        exit={{ opacity: 0, transition: exit }}
      />
      <motion.div ref={modal} className="relative w-full max-w-md rounded-2xl bg-surface p-5 shadow-xl sm:p-6" role="dialog" aria-modal="true" aria-labelledby="review-form-title"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ opacity: 0, y: shift, transition: exit }}>
        <div className="mb-4 flex items-center justify-between">
          <h3 id="review-form-title" className="text-lg font-bold text-text-primary">{t('product.reviews.write')}</h3>
          <button type="button" onClick={requestClose} disabled={isSubmitting} className="rounded-lg p-1 text-text-muted transition-colors hover:bg-surface-3 hover:text-text-primary disabled:cursor-default disabled:opacity-40" aria-label={t('reviews.close_form')}>
            <FiX className="h-5 w-5" />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="review-author" className="mb-1 block text-sm font-medium text-text-primary">{t('reviews.name')}</label>
            <input ref={nameInput} id="review-author" type="text" value={author} readOnly={!!initialReview} onChange={(event) => setAuthor(event.target.value)} placeholder={t('reviews.name_placeholder')} className="w-full rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm text-text-primary placeholder-text-muted focus:border-primary focus:outline-none" />
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-text-primary">{t('reviews.rating')}</legend>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((star) => {
                const active = rating >= star
                return (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    aria-label={t('reviews.stars_count', { count: star })}
                    aria-pressed={rating === star}
                    className={`inline-flex items-center justify-center p-0.5 transition-transform hover:scale-105 focus:outline-none ${active ? 'text-amber-400 dark:text-amber-300' : 'text-text-muted hover:text-amber-300'}`}
                  >
                    <svg width="26" height="26" viewBox="0 0 24 24" fill={active ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M12 2.5l2.95 5.98 6.6.96-4.78 4.66 1.13 6.58L12 17.77l-5.9 3.1.13-6.58L2.45 9.44l6.6-.96z" />
                    </svg>
                  </button>
                )
              })}
            </div>
          </fieldset>
          <div>
            <label htmlFor="review-text" className="mb-1 block text-sm font-medium text-text-primary">{t('reviews.text')}</label>
            <textarea id="review-text" value={text} onChange={(event) => setText(event.target.value)} rows={4} placeholder={t('reviews.text_placeholder')} className="w-full resize-none rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm text-text-primary placeholder-text-muted focus:border-primary focus:outline-none" />
          </div>
          {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
          <div className="flex gap-3">
            <button type="button" onClick={requestClose} disabled={isSubmitting} className="flex-1 rounded-xl border border-border px-4 py-2.5 text-sm font-medium text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-default disabled:opacity-50">{t('reviews.cancel')}</button>
            <button type="submit" disabled={isSubmitting} className="flex-1 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-default disabled:opacity-50 dark:text-[#08090C]">{t('reviews.submit')}</button>
          </div>
        </form>
      </motion.div>

      {/* #10: the confirmation sits above the form and keeps every typed value. */}
      <DiscardChangesDialog
        open={confirmDiscard}
        title={t('common.unsaved_title')}
        description={t('common.unsaved_desc')}
        pending={isSubmitting}
        onStay={stayEditing}
        onDiscard={discardAndClose}
      />
    </div>
  )
}
