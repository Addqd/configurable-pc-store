import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FiShoppingCart } from 'react-icons/fi'
import { catalogDisplay } from '../../i18n/catalogDisplay'
import { characteristicLines } from '../../i18n/characteristics'
import type { Product } from '../../data/product'
import { useServerCart } from '../../api/useServerCart'
import { useFormatPrice } from '../../utils/useFormatPrice'
import { Skeleton } from '../ui/skeleton'
import { useImageLoadState } from '../ui/useImageLoadState'
import { CATALOG_CARD_XL } from '../catalogCardGeometry'
import { isPrebuiltProduct, PREBUILT_MEDIA_FRAME } from '../productCardImage'

/**
 * Marketplace card of the favorites page.
 *
 * Independent copy of the approved catalog card: same width/height behaviour,
 * image region, paddings, borders, corners, typography, colors, hover and cart
 * action, because the favorites page must look exactly like the catalog. It is a
 * separate component on purpose — the catalog card is a visual reference here, not
 * a shared dependency — and it deliberately has no heart/remove control: the
 * product page stays the single place where a favorite is added or removed.
 *
 * The product name is source-owned catalogue data: it is displayed exactly as the
 * catalogue stores it, in every interface language. Only the reference vocabulary
 * (category label, characteristic values) goes through `catalogDisplay()`.
 *
 * The `xl` sizing comes from the shared `CATALOG_CARD_XL` map, the same one the
 * catalog card uses, so the two cards cannot drift apart at the six-column width.
 */
export function FavoriteProductCard({ product }: { product: Product }) {
  const { t, i18n } = useTranslation()
  const formatPrice = useFormatPrice()
  const { addProduct, add } = useServerCart()
  const rating = product.rating
  const reviewCount = product.reviewCount
  const { state: imageState, imgRef, onLoad, onError } = useImageLoadState()
  // Exact catalog-card rule: prebuilt PCs are presented in a real 3:2 frame inside
  // the shared 4:3 slot, every other category keeps its 4:3 picture.
  const prebuilt = isPrebuiltProduct(product)
  // Structured short characteristics are formatted for the active language; the
  // pre-formatted demo lines are only a fallback.
  const lines = characteristicLines(product.characteristics, product.shortSpecs ?? product.specs, {
    limit: 2, language: i18n.resolvedLanguage ?? 'ru',
  })
  const handleAdd = () => addProduct(product.id)
  const ratingRow = (className: string) => (
    <div className={className} aria-label={reviewCount ? t('product.rating_label', { rating, count: reviewCount }) : t('product.no_reviews')}>
      <span className="text-amber-400" aria-hidden="true">★</span>
      {reviewCount ? <><span className="text-text-secondary">{rating.toFixed(1)}</span><span className="text-text-muted">({reviewCount})</span></> : <span className="text-text-muted">{t('product.no_reviews')}</span>}
    </div>
  )
  return (
    <article
      className="group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-border-hover hover:shadow-md"
      data-testid="favorite-product-card"
    >
      {/* One accessible stretched link makes the entire card a details target; the cart button stays above it. */}
      <Link to={`/products/${product.slug}`} className="absolute inset-0 z-10 rounded-lg" aria-label={t('product.details_label', { name: product.name })} />
      <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-surface-3">
        {imageState === 'loading' && <Skeleton className="absolute inset-0 rounded-none" />}
        {prebuilt
          ? <span className={`relative ${PREBUILT_MEDIA_FRAME}`}>
            <img ref={imgRef} src={product.image} alt={product.name} loading="lazy" onLoad={onLoad} onError={onError} className="h-full w-full object-contain" />
          </span>
          : <img ref={imgRef} src={product.image} alt={product.name} loading="lazy" onLoad={onLoad} onError={onError} className={`h-full w-full object-contain p-2 ${CATALOG_CARD_XL.imagePadding}`} />}
      </div>
      <div className={`flex flex-1 flex-col p-2.5 ${CATALOG_CARD_XL.padding}`}>
        <p className={`mb-0.5 truncate text-[11px] text-text-muted ${CATALOG_CARD_XL.category}`} title={catalogDisplay(product.category)}>{catalogDisplay(product.category)}</p>
        {/* Same reserved block as the catalog card: name, characteristics and rating
            distribute the remaining height, so every bottom row keeps its position. */}
        <div className={`flex min-h-[6.25rem] flex-1 flex-col justify-between ${CATALOG_CARD_XL.reservedBlock}`}>
          <p className={`mb-1 text-xs font-semibold leading-snug text-text-primary line-clamp-2 transition-colors group-hover:text-primary ${CATALOG_CARD_XL.title}`} title={product.name}>{product.name}</p>
          <div className={`mb-1 min-h-[2rem] text-[11px] leading-4 text-text-muted ${CATALOG_CARD_XL.characteristics}`}>
            {lines.map((spec, i) => <p key={`${i}-${spec}`} className="truncate" title={spec}>{spec}</p>)}
          </div>
          {ratingRow(`flex min-h-5 items-center gap-1 text-[11px] ${CATALOG_CARD_XL.rating}`)}
        </div>
        <p className={`mt-1 mb-1.5 whitespace-nowrap text-sm font-bold text-text-primary ${CATALOG_CARD_XL.price}`}>{formatPrice(product.price)}</p>
        <button type="button" onClick={handleAdd} disabled={add.isPending} className={`relative z-20 flex h-8 w-full items-center justify-center rounded-md bg-primary-light text-primary transition-colors hover:bg-primary hover:text-white dark:hover:text-[#08090C] pc-hover-icon ${CATALOG_CARD_XL.cartButton}`} aria-label={t('product.add_to_cart_named', { name: product.name })}>
          <FiShoppingCart aria-hidden="true" className={`h-4 w-4 ${CATALOG_CARD_XL.cartIcon}`} />
        </button>
      </div>
    </article>
  )
}
