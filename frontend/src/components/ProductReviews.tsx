import { localeDateTime } from '../i18n/format'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { FiChevronDown } from 'react-icons/fi'
import { AnimatePresence } from 'motion/react'
import cubeIcon from '../assets/logo/cube.png'
import { ReviewForm, type NewReview } from './ReviewForm'
import { StarRating } from './StarRating'
import { ExpandableText } from './ExpandableText'
import type { Review } from '../data/productDetails'
import { ProductReviewsSkeleton } from './skeletons/StoreSkeletons'
import { Select } from './ui/select'
import { REVIEW_BATCH } from '../data/reviewPaging'
import { initials } from '../lib/initials'

export type ReviewSort = 'newest' | 'oldest' | 'rating'

interface ProductReviewsProps {
  /** The reviews currently revealed, already ordered by the server. */
  reviews: Review[]
  rating: number
  reviewCount: number
  sort: ReviewSort
  onSortChange: (sort: ReviewSort) => void
  onAddReview: (review: NewReview) => void | Promise<void>
  ownReview?: Review | null
  onDeleteReview?: () => void
  accountName?: string
  reviewDisabled?: boolean
  /** The review list is its own request: the rest of the page is already loaded. */
  loading?: boolean
  /** The first page failed: an empty list would be a false statement. */
  error?: boolean
  onRetry?: () => void
  /** More reviews exist on the server than are currently revealed. */
  hasMore?: boolean
  onShowMore?: () => void
  loadingMore?: boolean
  /** A next-page request failed; the revealed reviews stay visible. */
  moreError?: boolean
}

export function ProductReviews({ reviews, rating, reviewCount, sort, onSortChange, onAddReview, ownReview, onDeleteReview, accountName, reviewDisabled, loading = false, error = false, onRetry, hasMore = false, onShowMore, loadingMore = false, moreError = false }: ProductReviewsProps) {
  const { t } = useTranslation()
  const [openForm, setOpenForm] = useState(false)
  // The server owns the order; nothing is re-sorted here, and newly revealed
  // reviews are plain list items that appear directly in their final position.

  return (
    <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <span className="text-4xl font-bold text-text-primary">{reviewCount > 0 ? rating.toFixed(1) : '—'}</span>
          <div className="flex flex-col">
            <StarRating rating={rating} />
            <span className="mt-1 text-xs text-text-muted">{t('product.reviews.review_count', { count: reviewCount })}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setOpenForm(true)}
            disabled={reviewDisabled}
            className="inline-flex items-center gap-2 rounded-xl border border-primary px-4 py-2 text-sm font-semibold text-primary transition-colors hover:bg-primary-light"
          >{ownReview ? t('reviews.edit') : t('product.reviews.write')}</button>
          {ownReview && <button type="button" onClick={onDeleteReview} className="text-sm text-text-muted hover:text-primary">{t('reviews.delete')}</button>}
          <Select
            value={sort}
            onChange={(next) => onSortChange(next as ReviewSort)}
            options={[
              { value: 'newest', label: t('product.reviews.sort_newest') },
              { value: 'oldest', label: t('product.reviews.sort_oldest') },
              { value: 'rating', label: t('product.reviews.sort_rating') },
            ]}
            className="min-w-[140px] rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-text-primary transition-colors hover:border-border-hover focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
            aria-label={t('product.reviews.sort_label')}
          />
        </div>
      </div>

      {loading ? (
        <ProductReviewsSkeleton />
      ) : (
        <>
          {error && (
            <p role="alert" className="flex flex-wrap items-center gap-3 py-2 text-sm text-red-500">
              {t('common.load_error')}
              {onRetry && (
                <button type="button" onClick={onRetry}
                  className="rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button>
              )}
            </p>
          )}
          {reviews.length === 0 ? (
            // "No reviews yet" is only true after a successful empty response.
            !error && <p className="py-5 text-sm text-text-muted">{t('product.reviews.empty')}</p>
          ) : (
            <div className={error ? 'mt-4 space-y-4' : 'space-y-4'}>
              {reviews.map(review => {
                // The API's `displayed_at` is the date the store presents publicly;
                // it is shown in Moscow time, never as a raw ISO timestamp.
                const displayedDate = localeDateTime(review.date)
                return (
                  <article key={review.id} className="border-b border-border pb-4 last:border-0 last:pb-0">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-light text-sm font-semibold text-primary">
                        {initials(review.author)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-text-primary">{review.author}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <StarRating rating={review.rating} />
                        {displayedDate && <span className="hidden text-xs text-text-muted sm:block">{displayedDate}</span>}
                      </div>
                    </div>
                    <div className="mt-3">
                      {/* The customer's own words: only this body expands here, and it
                          is shown exactly as it was written — the interface language
                          never rewrites a review body. */}
                      <ExpandableText
                        text={review.text}
                        className="text-sm leading-relaxed text-text-secondary"
                        expandLabel={t('product.reviews.expand')}
                        collapseLabel={t('product.reviews.collapse')}
                        controlClassName="mt-1.5"
                      />
                    </div>
                    {replyText(review) && (
                      // The store answer is a compact indented note, not a second card.
                      // The public contract exposes the reply text only, so no reply
                      // author or timestamp is invented for it.
                      <div className="mt-3 ml-2 flex gap-2.5 border-l-2 border-primary pl-3">
                        <img src={cubeIcon} alt="" aria-hidden="true" className="mt-0.5 h-[18px] w-[18px] shrink-0 object-contain" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-text-primary">{t('product.reviews.store_reply')}</p>
                          {/* The gap under the label belongs to this wrapper, never to the
                              measured paragraph: a margin on the text would shift it away
                              from the blur that covers its third line. */}
                          <div className="mt-1">
                            <ExpandableText
                              text={replyText(review)}
                              className="text-sm leading-relaxed text-text-secondary"
                              expandLabel={t('product.reviews.expand')}
                              collapseLabel={t('product.reviews.collapse')}
                              controlClassName="mt-1.5"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
          {hasMore && (
            <div>
              {/* Decorative fade above the control: it softens the cut of the list
                  without covering or blocking any review. Static, never animated. */}
              <div aria-hidden="true" className="pointer-events-none -mt-12 h-12 bg-gradient-to-t from-surface via-surface/70 to-transparent" />
              <button
                type="button"
                onClick={() => onShowMore?.()}
                disabled={loadingMore}
                aria-busy={loadingMore}
                className="mt-1 flex w-full items-center justify-center gap-2 rounded-lg border border-primary/45 bg-primary-light/60 py-2.5 text-sm font-semibold text-primary transition-colors hover:border-primary hover:bg-primary-light disabled:cursor-default disabled:opacity-60"
              >{t('product.reviews.show_more', { count: REVIEW_BATCH })}<FiChevronDown aria-hidden="true" className="h-4 w-4" /></button>
              {moreError && (
                <p role="alert" className="mt-2 flex flex-wrap items-center justify-center gap-3 text-sm text-red-500">
                  {t('common.load_error')}
                  <button type="button" onClick={() => onShowMore?.()}
                    className="rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button>
                </p>
              )}
            </div>
          )}
        </>
      )}
      {/* The presence host stays mounted for the whole section lifetime, so closing
          the form runs its exit animation before React removes it. */}
      <AnimatePresence>
        {openForm && <ReviewForm key="review-form" onSubmit={onAddReview} onClose={() => setOpenForm(false)} initialReview={ownReview ? { author: ownReview.author, rating: ownReview.rating, text: ownReview.text } : accountName ? { author: accountName, rating: 5, text: '' } : undefined} />}
      </AnimatePresence>
    </section>
  )
}

/**
 * The reply to show, or an empty string.
 *
 * A reply that is missing, null or only whitespace is not a reply: it must not
 * produce an empty block, a lone border or an expansion control.
 */
function replyText(review: Review): string {
  return review.storeReply?.trim() ?? ''
}
