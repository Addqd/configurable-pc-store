import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { FiEdit2, FiPlus, FiTrash2 } from 'react-icons/fi'
import {
  useCreateReviewApiV1AdminProductsProductIdReviewsPost,
  useDeleteReviewApiV1AdminReviewsReviewIdDelete,
  useUpdateReviewApiV1AdminReviewsReviewIdPatch,
} from '../../api/generated/client'
import type { AdminReviewOut, AdminReviewUpdate } from '../../api/generated/model'
import { adminErrorText } from '../../admin/params'
import { moscowFieldsFromTimestamp, moscowTimestamp } from '../../admin/moscowTime'
import { invalidateAfterReviewChange } from '../../admin/queryInvalidation'
import { notifications } from '../../lib/notifications'
import { reviewUpdateMessageKeys } from '../../admin/notificationMessages'
import { currentSessionIdentity } from '../../stores/accountStore'
import { AdminDialog, AdminDialogClose } from './AdminDialog'
import { useDialogTitleId } from './useDialogTitleId'
import { DeleteConfirmationModal } from './DeleteConfirmationModal'
import { isDraftDirty, normalizeOptionalText, normalizeText } from '../../utils/draftComparison'
import { StarInput } from './Stars'
import { TextField, TextareaField, Toggle } from './AdminFields'
import { adminPrimaryButton, adminSecondaryButton } from './adminStyles'

interface ReviewEditorProps {
  productId: number
  /** `null` opens a fresh create form; a review opens edit mode. */
  review: AdminReviewOut | null
  onClose: () => void
  onSaved: () => void
  onDeleted: () => void
}

interface ReviewFormState {
  author: string
  rating: number
  body: string
  date: string
  time: string
  isPublished: boolean
  storeReply: string
}

function initialState(review: AdminReviewOut | null): ReviewFormState {
  // A new review starts from the current store-zone time, an existing one from
  // the store-zone fields of its stored timestamp: the device clock is irrelevant.
  const { date, time } = moscowFieldsFromTimestamp(review?.displayed_at ?? null)
  return {
    author: review?.author_name ?? review?.reviewer_name ?? '',
    rating: review?.rating ?? 0,
    body: review?.body ?? '',
    date,
    time,
    isPublished: review?.is_published ?? true,
    storeReply: review?.store_reply ?? '',
  }
}

/**
 * One reusable review form for both modes, presented as a compact dialog.
 * Creation starts from empty fields with the current Moscow date/time and no
 * delete action; editing is populated from the selected review and respects
 * customer-authored content limits. The `displayed_at` timestamp is only sent
 * when the date/time controls actually changed, so editing other fields keeps
 * the stored seconds intact.
 *
 * The date and time controls hold Moscow wall-clock values, the same ones the
 * public review list shows, so an administrator in any time zone edits the
 * moment visitors actually see.
 */
export function ReviewEditor({ productId, review, onClose, onSaved, onDeleted }: ReviewEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const editing = review !== null
  const lockedContent = review !== null && review.source !== 'admin'
  const [initial] = useState(() => initialState(review))
  const [form, setForm] = useState<ReviewFormState>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  /** Open state of the discard confirmation (#10). */
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const titleId = useDialogTitleId('review-editor-dialog')
  const discardTitleId = useDialogTitleId('review-discard-dialog')

  /**
   * Whether closing now would lose a moderation edit (#10).
   *
   * All editable fields participate. Text fields are compared the way the save
   * normalizes them (collapsed whitespace, blank reply == no reply), so an
   * untouched value never looks dirty and a real edit always does.
   */
  const isDirty = isDraftDirty(
    initial as unknown as Record<string, unknown>,
    form as unknown as Record<string, unknown>,
    {
      author: (value: string) => normalizeText(value),
      body: (value: string) => normalizeText(value),
      storeReply: (value: string) => normalizeOptionalText(value),
    },
  )

  /**
   * The single dismissal entry point (#10).
   *
   * Inert while a request is pending, asks for confirmation for a real draft, and
   * closes directly when nothing would be lost. The deletion confirmation owns the
   * screen while it is open, so the two can never stack.
   */
  const requestClose = () => {
    if (pending || deleteReview.isPending) return
    if (confirmDelete) return
    if (isDirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  const stayEditing = () => setConfirmDiscard(false)

  const discardAndClose = () => {
    if (pending) return
    setConfirmDiscard(false)
    onClose()
  }

  const invalidate = () => invalidateAfterReviewChange(queryClient)

  const createReview = useCreateReviewApiV1AdminProductsProductIdReviewsPost()
  const updateReview = useUpdateReviewApiV1AdminReviewsReviewIdPatch()
  const deleteReview = useDeleteReviewApiV1AdminReviewsReviewIdDelete()
  const pending = createReview.isPending || updateReview.isPending
  const timestampChanged = form.date !== initial.date || form.time !== initial.time

  const setField = <K extends keyof ReviewFormState>(key: K, value: ReviewFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => ({ ...current, [key]: '' }))
    setServerError(null)
  }

  const validate = (): boolean => {
    const next: Record<string, string> = {}
    if (!lockedContent && !form.author.trim()) next.author = t('admin.reviews.validation_author')
    if (!lockedContent && (form.rating < 1 || form.rating > 5)) next.rating = t('admin.reviews.validation_rating')
    if (!lockedContent && !form.body.trim()) next.body = t('admin.reviews.validation_body')
    if (moscowTimestamp(form.date, form.time) === null) {
      next.date = t('admin.errors.validation')
    }
    setErrors(next)
    return Object.keys(next).length === 0
  }

  const submit = async () => {
    if (pending) return
    setServerError(null)
    if (!validate()) return
    const session = currentSessionIdentity()
    // Submitted values against the review that was on screen: one save yields
    // exactly one consolidated confirmation (and one error with the same intent).
    const keys = reviewUpdateMessageKeys({
      content: !lockedContent && (form.author.trim() !== initial.author
        || form.rating !== initial.rating || form.body.trim() !== initial.body.trim()),
      publication: form.isPublished !== initial.isPublished,
      reply: (form.storeReply.trim() || '') !== initial.storeReply.trim(),
      replyRemoved: form.storeReply.trim() === '',
      published: form.isPublished,
    })
    try {
      if (!review) {
        const displayedAt = moscowTimestamp(form.date, form.time)
        if (!displayedAt) return
        await createReview.mutateAsync({
          productId,
          data: {
            author_name: form.author.trim(),
            rating: form.rating,
            body: form.body.trim(),
            is_published: form.isPublished,
            displayed_at: displayedAt,
            store_reply: form.storeReply.trim() || null,
          },
        })
        void invalidate()
        notifications.success('notifications.admin.review_created', { session })
        onClose()
        onSaved()
        return
      }

      // #6: only fields that actually differ from the version on screen are sent.
      // Re-sending an untouched field would overwrite whatever another
      // administrator changed in it in the meantime. `expected_updated_at` is the
      // precondition the server compares under its row lock; a stale value is
      // answered with 409 and this draft stays exactly as it is.
      const data: AdminReviewUpdate = { expected_updated_at: review.updated_at }
      if (!lockedContent) {
        if (form.author.trim() !== initial.author.trim()) data.author_name = form.author.trim()
        if (form.rating !== initial.rating) data.rating = form.rating
        if (form.body.trim() !== initial.body.trim()) data.body = form.body.trim()
      }
      if (form.isPublished !== initial.isPublished) data.is_published = form.isPublished
      // An empty reply becomes `null` only when the administrator really cleared a
      // stored reply — never as an artefact of re-sending the same value.
      const replyDraft = form.storeReply.trim() || null
      if (replyDraft !== (initial.storeReply.trim() || null)) data.store_reply = replyDraft
      if (timestampChanged) {
        const displayedAt = moscowTimestamp(form.date, form.time)
        if (!displayedAt) return
        data.displayed_at = displayedAt
      }
      if (Object.keys(data).filter((key) => key !== 'expected_updated_at').length === 0) {
        // Nothing changed: no request, no toast, no false confirmation.
        onClose()
        return
      }
      await updateReview.mutateAsync({ reviewId: review.id, data })
      void invalidate()
      notifications.success(keys.success, { session })
      onClose()
      onSaved()
    } catch (error) {
      setServerError(adminErrorText(error))
      notifications.error(review ? keys.error : 'notifications.admin.review_create_failed', { session })
    }
  }

  const remove = async () => {
    if (!review || deleteReview.isPending) return
    setServerError(null)
    const session = currentSessionIdentity()
    try {
      await deleteReview.mutateAsync({ reviewId: review.id })
      setConfirmDelete(false)
      void invalidate()
      notifications.success('notifications.admin.review_deleted', { session })
      onClose()
      onDeleted()
    } catch (error) {
      setServerError(adminErrorText(error))
      notifications.error('notifications.admin.review_delete_failed', { session })
    }
  }

  return (
    <AdminDialog
      open
      onClose={requestClose}
      closeDisabled={pending}
      labelledBy={titleId}
      widthClass="max-w-[620px]"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {editing
            ? <FiEdit2 className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            : <FiPlus className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />}
          <h2 id={titleId} className="text-lg font-semibold text-text-primary sm:text-xl">
            {editing ? t('admin.reviews.edit_title') : t('admin.reviews.create_title')}
          </h2>
        </div>
        <AdminDialogClose onClick={requestClose} disabled={pending} />
      </div>

      <div className="mt-4 border-t border-border pt-4">
        {lockedContent && (
          <p className="mb-3 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-text-secondary">
            {t('admin.reviews.customer_locked')}
          </p>
        )}
        {review?.source === 'admin' && (
          <p className="mb-3 text-xs text-text-muted">{t('admin.reviews.admin_source')}</p>
        )}

        <div className="space-y-3.5">
          <TextField
            id="review-author"
            label={t('admin.reviews.author')}
            required
            value={form.author}
            maxLength={120}
            disabled={lockedContent || pending}
            error={errors.author}
            onChange={(event) => setField('author', event.target.value)}
          />

          <div>
            <p className="mb-1.5 block text-sm font-medium text-text-primary">
              {t('admin.reviews.rating')} <span className="text-text-secondary" aria-hidden="true">*</span>
            </p>
            <StarInput
              value={form.rating}
              onChange={(value) => setField('rating', value)}
              disabled={lockedContent || pending}
              required
            />
            {errors.rating && <p className="mt-1.5 text-xs text-danger" role="alert">{errors.rating}</p>}
          </div>

          <TextareaField
            id="review-body"
            label={t('admin.reviews.body')}
            required
            value={form.body}
            maxLength={5000}
            rows={3}
            disabled={lockedContent || pending}
            error={errors.body}
            onChange={(event) => setField('body', event.target.value)}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id="review-date"
              label={t('admin.reviews.date')}
              type="date"
              value={form.date}
              disabled={pending}
              error={errors.date}
              onChange={(event) => setField('date', event.target.value)}
            />
            <TextField
              id="review-time"
              label={t('admin.reviews.time')}
              type="time"
              value={form.time}
              disabled={pending}
              onChange={(event) => setField('time', event.target.value)}
            />
          </div>

          <Toggle
            id="review-published"
            label={t('admin.reviews.publication')}
            description={form.isPublished ? t('admin.reviews.published') : t('admin.reviews.hidden')}
            checked={form.isPublished}
            disabled={pending}
            onChange={(checked) => setField('isPublished', checked)}
          />

          <TextareaField
            id="review-reply"
            label={t('admin.reviews.store_reply')}
            value={form.storeReply}
            maxLength={2000}
            rows={2}
            placeholder={t('admin.reviews.store_reply_placeholder')}
            disabled={pending}
            onChange={(event) => setField('storeReply', event.target.value)}
          />
        </div>

        {serverError && (
          <p role="alert" className="mt-3 rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-sm text-danger">
            {serverError}
          </p>
        )}

        <div className="mt-5 flex flex-col-reverse gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            {editing && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={pending}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-danger-border bg-surface px-4 text-sm font-medium text-danger transition-colors hover:bg-danger-surface disabled:cursor-not-allowed disabled:opacity-60"
              >
                <FiTrash2 className="h-4 w-4" aria-hidden="true" />
                {t('admin.reviews.delete')}
              </button>
            )}
          </div>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button type="button" onClick={requestClose} disabled={pending} className={adminSecondaryButton}>
              {t('admin.common.cancel')}
            </button>
            <button type="button" onClick={() => void submit()} disabled={pending} className={adminPrimaryButton}>
              {pending
                ? t('admin.common.saving')
                : editing ? t('admin.reviews.submit_save') : t('admin.reviews.submit_create')}
            </button>
          </div>
        </div>
      </div>

      <DeleteConfirmationModal
        open={confirmDelete}
        title={t('admin.reviews.delete_title')}
        description={t('admin.reviews.delete_desc')}
        warning={t('admin.reviews.delete_warning')}
        note={t('admin.reviews.delete_note')}
        confirmLabel={t('admin.reviews.delete_confirm')}
        pending={deleteReview.isPending}
        error={deleteReview.isError ? adminErrorText(deleteReview.error) : null}
        onCancel={() => { if (!deleteReview.isPending) { setConfirmDelete(false); deleteReview.reset() } }}
        onConfirm={() => void remove()}
      />

      {/* #10: nested above the editor, so `AdminDialog`'s depth handling keeps the
          focus trap, Escape ownership and scroll lock correct. */}
      <AdminDialog
        open={confirmDiscard}
        onClose={stayEditing}
        closeDisabled={pending}
        labelledBy={discardTitleId}
        widthClass="max-w-[460px]"
      >
        <h2 id={discardTitleId} className="text-lg font-semibold text-text-primary">
          {t('admin.form.unsaved_title')}
        </h2>
        <p className="mt-2 text-sm text-text-secondary">{t('admin.form.unsaved_desc')}</p>
        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button type="button" disabled={pending} onClick={stayEditing} className={adminSecondaryButton}>
            {t('admin.form.unsaved_stay')}
          </button>
          <button type="button" disabled={pending} onClick={discardAndClose} className={adminPrimaryButton}>
            {t('common.unsaved_discard')}
          </button>
        </div>
      </AdminDialog>
    </AdminDialog>
  )
}
