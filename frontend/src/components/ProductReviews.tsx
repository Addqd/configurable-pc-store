import { demoReviewDisplay } from '../i18n/catalogDisplay'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { FiChevronDown } from 'react-icons/fi'
import { ReviewForm, type NewReview } from './ReviewForm'
import { StarRating } from './StarRating'
import type { Review } from '../data/productDetails'
import { ProductReviewsSkeleton } from './skeletons/StoreSkeletons'
import { INITIAL_VISIBLE_REVIEWS, REVIEW_BATCH } from '../data/reviewPaging'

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
  const reduceMotion = useReducedMotion()
  const [openForm, setOpenForm] = useState(false)
  // The server owns the order; nothing is re-sorted here.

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
          <label className="relative inline-flex min-w-[140px] items-center justify-between overflow-hidden rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-text-primary">
            <span>{t('product.reviews.sort_' + sort)}</span>
            <select
              value={sort}
              onChange={(event) => onSortChange(event.target.value as ReviewSort)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              aria-label={t('product.reviews.sort_label')}
            >
              <option value="newest">{t('product.reviews.sort_newest')}</option>
              <option value="oldest">{t('product.reviews.sort_oldest')}</option>
              <option value="rating">{t('product.reviews.sort_rating')}</option>
            </select>
          </label>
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
              {reviews.map((review, index) => (
                <motion.article
                  key={review.id}
                  // Only the newly revealed batch animates in: the reviews already on
                  // screen keep their position and never re-animate.
                  initial={reduceMotion || index < INITIAL_VISIBLE_REVIEWS ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.28, ease: 'easeOut', delay: reduceMotion ? 0 : Math.min(index % 10, 9) * 0.02 }}
                  className="border-b border-border pb-4 last:border-0 last:pb-0"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-light text-sm font-semibold text-primary">
                      {initials(review.author)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-text-primary">{review.author}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StarRating rating={review.rating} />
                      <span className="hidden text-xs text-text-muted sm:block">{review.date}</span>
                    </div>
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-text-secondary">{demoReviewDisplay(review.text)}</p>
                </motion.article>
              ))}
            </div>
          )}
          <AnimatePresence initial={false}>
            {hasMore && (
              <motion.div
                key="reviews-more"
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reduceMotion ? undefined : { opacity: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
              >
                {/* Decorative fade above the control: it softens the cut of the list
                    without covering or blocking any review. */}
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
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
      {openForm && <ReviewForm onSubmit={onAddReview} onClose={() => setOpenForm(false)} initialReview={ownReview ? { author: ownReview.author, rating: ownReview.rating, text: ownReview.text } : accountName ? { author: accountName, rating: 5, text: '' } : undefined} />}
    </section>
  )
}

function initials(name: string): string {
  return name.split(' ').filter(Boolean).map((word) => word[0]?.toUpperCase() ?? '').join('').slice(0, 2)
}
