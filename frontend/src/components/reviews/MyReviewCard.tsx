import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { FiArrowRight } from 'react-icons/fi'
import cubeIcon from '../../assets/logo/cube.png'
import placeholder from '../../assets/placeholder.jpg'
import { ExpandableText } from '../ExpandableText'
import { StarRating } from '../StarRating'
import { localeDate } from '../../i18n/format'
import { useFormatPrice } from '../../utils/useFormatPrice'
import type { MyReviewOut } from '../../api/generated/model'

/**
 * One own review: the product it belongs to on the left, the review itself and the
 * store reply on the right, in a single card.
 *
 * The card is page-specific on purpose: the product review list on `/products/:slug`
 * shows an author and a date column instead of a product, so it keeps its own
 * component untouched.
 */
export function MyReviewCard({ review }: { review: MyReviewOut }) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const product = review.product
  // The visible date is the review's submission date, like the order of the list.
  const submittedAt = localeDate(Date.parse(review.created_at))
  const productHref = `/products/${product.slug}`
  // A reply that is missing, null or only whitespace is not a reply: it must not
  // produce an empty panel, a lone icon or an expansion control.
  const reply = review.store_reply?.trim() ?? ''

  return (
    <article
      data-testid="my-review-card"
      className="pc-my-review-card grid grid-cols-[minmax(0,33%)_minmax(0,1fr)] items-start gap-6 rounded-2xl border border-border bg-surface p-4"
    >
      {/* ── Product ─────────────────────────────────────────────────────────── */}
      <div className="flex min-w-0 items-center gap-4">
        <div className="flex h-[96px] w-[124px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-2">
          <img
            src={product.cover_image_url || placeholder}
            alt={product.name}
            loading="lazy"
            onError={(event) => { event.currentTarget.src = placeholder }}
            className="h-full w-full object-contain p-1.5"
          />
        </div>
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-xs text-text-muted" title={product.category}>{product.category}</p>
          <p className="pc-my-reviews-body mt-1 text-sm font-semibold leading-snug text-text-primary line-clamp-2" title={product.name}>{product.name}</p>
          <p className="mt-2 text-lg font-bold leading-none text-text-primary">{formatPrice(Number(product.price))}</p>
          <Link
            to={productHref}
            className="pc-my-reviews-body mt-2 inline-flex w-fit items-center gap-1.5 rounded text-sm font-semibold text-primary transition-colors hover:text-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {t('my_reviews.to_product')}
            <FiArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {/* ── Review and store reply ──────────────────────────────────────────── */}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <StarRating rating={review.rating} />
          {submittedAt && (
            <time dateTime={review.created_at} className="pc-my-reviews-body text-xs text-text-muted">{submittedAt}</time>
          )}
        </div>
        <div className="mt-2" data-testid="my-review-body">
          {/* The customer's own words: only this body expands here. */}
          <ExpandableText
            text={review.body}
            className="pc-my-reviews-body text-sm leading-relaxed text-text-secondary"
            expandLabel={t('product.reviews.expand')}
            collapseLabel={t('product.reviews.collapse')}
            controlClassName="mt-1"
          />
        </div>
        {reply && (
          // The store answer belongs to this review: a tinted panel inside the same
          // card, never a second card. The public contract exposes the reply text
          // only, so no reply author or date is invented.
          <div className="pc-my-review-reply mt-3 flex gap-2.5 rounded-xl bg-surface-3 px-3 py-2.5" data-testid="my-review-store-reply">
            <img src={cubeIcon} alt="" aria-hidden="true" className="mt-0.5 h-[18px] w-[18px] shrink-0 object-contain" />
            <div className="min-w-0 flex-1">
              <p className="pc-my-reviews-body text-sm font-semibold text-text-primary">{t('product.reviews.store_reply')}</p>
              {/* The gap under the label belongs to this wrapper, never to the
                  measured paragraph: a margin on the text would shift it away from
                  the blur that covers its third line. */}
              <div className="mt-1">
                <ExpandableText
                  text={reply}
                  className="pc-my-reviews-body text-sm leading-relaxed text-text-secondary"
                  expandLabel={t('product.reviews.expand')}
                  collapseLabel={t('product.reviews.collapse')}
                  controlClassName="mt-1"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </article>
  )
}
