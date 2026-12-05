import { useTranslation } from 'react-i18next'
import type { Product } from '../data/product'
import { useServerCart } from '../api/useServerCart'
import { useFormatPrice } from '../utils/useFormatPrice'
import { FiShoppingCart } from 'react-icons/fi'
import { Link } from 'react-router'
import type { ReactNode } from 'react'
import { Skeleton } from './ui/skeleton'
import { useImageLoadState } from './ui/useImageLoadState'
import { productCardImageBox, type ProductCardImageVariant } from './productCardImage'

interface ProductCardProps {
  product: Product
  /**
   * Thumbnail box of the card. Components keep the square 64×64 box; the prebuilt
   * PCs, whose assets are 3:2, get a 96×64 box so the picture keeps its aspect
   * ratio at the original height instead of shrinking inside a square.
   */
  imageVariant?: ProductCardImageVariant
}

export function ProductCard({ product, imageVariant = 'square' }: ProductCardProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const { addProduct, add } = useServerCart()
  const imageBox = productCardImageBox[imageVariant]
  // Home cards should stay compact even though Product Details uses individual specs.
  const specs = product.shortSpecs ?? product.specs
  const summaryLines = specs.length > 2
    ? [specs.slice(0, 2).join(' • '), specs.slice(2, 4).join(' • ')]
    : specs

  const handleCartClick = () => {
    addProduct(product.id)
  }
  const { state: imageState, imgRef, onLoad, onError } = useImageLoadState()

  return (
    <div className="rounded-lg border border-border bg-surface transition-all hover:border-border-hover hover:shadow-md">
      <div className="flex items-center gap-3 p-3">
        <Link
          to={`/products/${product.slug}`}
          className="group flex min-w-0 flex-1 items-center gap-3"
        >
          <span className={`relative block shrink-0 overflow-hidden rounded-md bg-surface-3 ${imageBox}`}>
            {imageState === 'loading' && <Skeleton className="absolute inset-0 rounded-none" />}
            <img
              ref={imgRef}
              src={product.image}
              alt={product.name}
              onLoad={onLoad}
              onError={onError}
              className={`${imageBox} shrink-0 rounded-md bg-surface-3 object-contain`}
            />
          </span>
          <div className="min-w-0 flex-1">
            <FadeOverflowLine>
              <h3 className="text-sm font-medium text-text-primary transition-colors group-hover:text-primary">
                {product.name}
              </h3>
            </FadeOverflowLine>
            {summaryLines.map((spec) => (
              <FadeOverflowLine key={spec} className="mt-0.5">
                <p className="text-xs text-text-muted">{spec}</p>
              </FadeOverflowLine>
            ))}
            <p className="mt-1 text-sm font-semibold text-text-primary">
              {formatPrice(product.price)}
            </p>
          </div>
        </Link>
        <button
          type="button"
          onClick={handleCartClick}
          disabled={add.isPending}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-primary/20 bg-primary/5 text-primary transition-colors hover:bg-primary hover:text-white dark:hover:text-[#08090C]"
          aria-label={t('product.add_to_cart')}
        >
          <FiShoppingCart className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

interface FadeOverflowLineProps {
  children: ReactNode
  className?: string
}

function FadeOverflowLine({ children, className = '' }: FadeOverflowLineProps) {
  return (
    <div className={`relative max-w-full overflow-hidden whitespace-nowrap pr-8 ${className}`.trim()}>
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface via-surface/90 to-transparent"
      />
    </div>
  )
}
