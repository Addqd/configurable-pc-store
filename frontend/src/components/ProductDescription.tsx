import { useTranslation } from 'react-i18next'
import type { EnrichedProduct } from '../data/productDetails'
import { ExpandableText } from './ExpandableText'

interface ProductDescriptionProps {
  product: EnrichedProduct
}

/**
 * How the product description is folded: four fully readable lines, five visible
 * while collapsed (the fifth is the faded one), and no folding at all until a
 * sixth rendered line exists. The review body keeps its own defaults.
 */
const DESCRIPTION_PREVIEW_LINES = 4
const DESCRIPTION_COLLAPSED_LINES = 5
const DESCRIPTION_EXPAND_THRESHOLD_LINES = 5

export function ProductDescription({ product }: ProductDescriptionProps) {
  const { t } = useTranslation()
  return (
    <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
      <h2 className="mb-3 text-lg font-bold text-text-primary">{t('product.description')}</h2>
      {/* The stored description is plain text whose paragraph breaks are real
          newlines. `whitespace-pre-wrap` keeps them (and every blank line) while
          still wrapping long lines, so nothing is turned into HTML or Markdown. */}
      <ExpandableText
        text={product.description}
        className="font-sans whitespace-pre-wrap break-words text-base leading-relaxed text-text-secondary"
        expandLabel={t('product.reviews.expand')}
        collapseLabel={t('product.reviews.collapse')}
        controlClassName="mt-4 flex justify-center"
        previewLines={DESCRIPTION_PREVIEW_LINES}
        collapsedLines={DESCRIPTION_COLLAPSED_LINES}
        expandThresholdLines={DESCRIPTION_EXPAND_THRESHOLD_LINES}
      />
    </section>
  )
}
