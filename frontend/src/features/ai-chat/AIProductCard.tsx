import { useTranslation } from 'react-i18next'
import { useFormatPrice } from '../../utils/useFormatPrice'
import type { DemoProduct } from './types'

/**
 * A demonstrational product suggestion.
 *
 * The card carries an explicit demo badge, uses the storefront price formatter so
 * the amount follows the visitor's display currency, and has **no** link: a mock
 * position has no catalog slug, and a fabricated `/products/...` URL would promise
 * a detail page that does not exist.
 */
export function AIProductCard({ product }: { product: DemoProduct }) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()

  return (
    <article className="pc-ai-product">
      <header className="pc-ai-product__head">
        <span className="pc-ai-product__category">{t(product.categoryKey)}</span>
      </header>
      <p className="pc-ai-product__name">{product.name}</p>
      <ul className="pc-ai-product__specs">
        {product.specs.map((spec) => (
          <li key={spec}>{spec}</li>
        ))}
      </ul>
      <p className="pc-ai-product__price">{formatPrice(product.priceRub)}</p>
    </article>
  )
}
