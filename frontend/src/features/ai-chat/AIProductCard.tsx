import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { LuImageOff, LuImage } from 'react-icons/lu'
import { useFormatPrice } from '../../utils/useFormatPrice'
import type { ProductCardModel } from './types'

/**
 * Compact production product card of the AI chat: real cover photograph,
 * verified category, readable clamped product name, short stored specs, current
 * real price and a link to the actual product page.
 */
export function AIProductCard({ product, to }: { product: ProductCardModel; to?: string }) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const [imageState, setImageState] = useState<'loading' | 'loaded' | 'error'>('loading')
  const category =
    product.categoryName ||
    t(`ai_chat.categories.${product.categorySlug}`, { defaultValue: product.categorySlug })
  const specsLine = product.shortSpecs.slice(0, 3).join(' · ')
  const availabilityLabel =
    product.availability === 'in_stock'
      ? t('ai_chat.product.inStock')
      : product.availability === 'out_of_stock'
        ? t('ai_chat.product.outOfStock')
        : t('ai_chat.product.stockUnknown')

  return (
    <Link
      to={to ?? (product.productUrl || `/products/${product.slug}`)}
      className="pc-ai-product"
      data-testid={`ai-product-card-${product.productId}`}
    >
      <span className="pc-ai-product__media">
        {imageState !== 'loaded' && (
          <span className="pc-ai-product__placeholder" aria-hidden="true">
            {imageState === 'error' ? <LuImageOff /> : <LuImage />}
            <span>{t('ai_chat.product.photo')}</span>
          </span>
        )}
        {product.imageUrl && imageState !== 'error' && (
          <img
            src={product.imageUrl}
            alt={product.name}
            loading="lazy"
            onLoad={() => setImageState('loaded')}
            onError={() => setImageState('error')}
            className="pc-ai-product__image"
            data-loaded={imageState === 'loaded'}
          />
        )}
      </span>
      <span className="pc-ai-product__body">
        <span className="pc-ai-product__category">{category}</span>
        <span className="pc-ai-product__name" title={product.name}>
          {product.name}
        </span>
        {specsLine && <span className="pc-ai-product__specs">{specsLine}</span>}
        <span className="pc-ai-product__meta">
          <span className="pc-ai-product__price">{formatPrice(product.priceRub)}</span>
          <span className="pc-ai-product__stock" data-availability={product.availability}>
            {availabilityLabel}
          </span>
        </span>
      </span>
    </Link>
  )
}
