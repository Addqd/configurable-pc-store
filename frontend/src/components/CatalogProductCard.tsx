import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { catalogDisplay } from '../i18n/catalogDisplay'
import { characteristicLines } from '../i18n/characteristics'
import type { Product } from '../data/product'
import { useServerCart } from '../api/useServerCart'
import { useFormatPrice } from '../utils/useFormatPrice'
import { FiShoppingCart } from 'react-icons/fi'
import { Link } from 'react-router'
import { Skeleton } from './ui/skeleton'
import { useImageLoadState } from './ui/useImageLoadState'

/**
 * Catalogue-only geometry at `xl`, where the grid is six columns wide.
 *
 * Six columns make a card 204.6667px wide instead of 173.7143px at the 1288px
 * usable content width of the 1320px shell, i.e. k = 204.6667 / 173.7143 ≈
 * 1.17818 wider. Every fixed internal measurement is multiplied by that factor so
 * the card keeps its proportions: 10px → 11.78px padding, 8px → 9.43px image
 * padding, 12px → 14.14px title, 11px → 12.96px metadata, 14px → 16.49px price,
 * 100px → 117.82px reserved text block, 32px → 37.7px action, 16px → 18.85px
 * icon, 4px → 4.71px and 6px → 7.07px gaps. Below `xl` the untouched base classes
 * keep the previous geometry, and the carousel variant never receives them at all.
 */
const CATALOG_XL = {
  padding: 'xl:p-[11.78px]',
  imagePadding: 'xl:p-[9.43px]',
  category: 'xl:mb-[2.36px] xl:text-[12.96px]',
  reservedBlock: 'xl:min-h-[117.82px]',
  title: 'xl:mb-[4.71px] xl:text-[14.14px]',
  characteristics: 'xl:mb-[4.71px] xl:min-h-[37.7px] xl:text-[12.96px] xl:leading-[18.85px]',
  rating: 'xl:min-h-[23.56px] xl:gap-[4.71px] xl:text-[12.96px]',
  price: 'xl:mt-[4.71px] xl:mb-[7.07px] xl:text-[16.49px]',
  cartButton: 'xl:h-[37.7px]',
  cartIcon: 'xl:h-[18.85px] xl:w-[18.85px]',
} as const

export function CatalogProductCard({ product, variant = 'catalog' }: { product: Product; variant?: 'catalog' | 'carousel' }) {
  const { t, i18n } = useTranslation()
  const formatPrice = useFormatPrice()
  const { addProduct, add } = useServerCart()
  // The carousel shows the same card without the catalogue-only metadata rows:
  // image, name, rating and a price/action row, exactly like the reference.
  const compact = variant === 'carousel'
  const rating = product.rating
  const reviewCount = product.reviewCount
  const { state: imageState, imgRef, onLoad, onError } = useImageLoadState()
  // Structured short characteristics are formatted for the active language;
  // the pre-formatted demo lines are only a fallback.
  const lines = characteristicLines(product.characteristics, product.shortSpecs ?? product.specs, {
    limit: 2, language: i18n.resolvedLanguage ?? 'ru',
  })
  // The compact card joins its (at most two) characteristics into one line.
  const compactLine = lines.join(' • ')
  const handleAdd = () => addProduct(product.id)
  // The rating markup is shared by both variants; only its place and anchoring differ.
  const ratingRow = (className: string) => (
    <div className={className} aria-label={reviewCount ? t('product.rating_label', { rating, count: reviewCount }) : t('product.no_reviews')}>
      <span className="text-amber-400" aria-hidden="true">★</span>
      {reviewCount ? <><span className="text-text-secondary">{rating.toFixed(1)}</span><span className="text-text-muted">({reviewCount})</span></> : <span className="text-text-muted">{t('product.no_reviews')}</span>}
    </div>
  )
  return (
    <article className={`group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-border-hover hover:shadow-md${compact ? ' h-full' : ''}`}>
      {/* One accessible stretched link makes the entire card a details target; the cart button stays above it. */}
      <Link to={`/products/${product.slug}`} className="absolute inset-0 z-10 rounded-lg" aria-label={t('product.details_label', { name: product.name })} />
      <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-surface-3">
        {imageState === 'loading' && <Skeleton className="absolute inset-0 rounded-none" />}
        <img ref={imgRef} src={product.image} alt={product.name} loading="lazy" onLoad={onLoad} onError={onError} className={`h-full w-full object-contain p-2${compact ? '' : ` ${CATALOG_XL.imagePadding}`}`} />
      </div>
      <div className={compact ? 'flex flex-1 flex-col p-3' : `flex flex-1 flex-col p-2.5 ${CATALOG_XL.padding}`}>
        {!compact && <p className={`mb-0.5 truncate text-[11px] text-text-muted ${CATALOG_XL.category}`} title={catalogDisplay(product.category)}>{catalogDisplay(product.category)}</p>}
        {/* One flex column holds the name, the characteristics and (in the catalogue)
            the rating, and distributes the remaining space between them: a one-line
            name leaves more of that space, a two-line name leaves less, and the last
            child stays on the bottom edge. The catalogue column keeps the height the
            name/characteristics/rating block always occupied (2.5rem name + 2rem
            characteristics + 1.25rem rating + 0.5rem margins = 6.25rem) so the card
            and its bottom rows keep their coordinates; the name itself reserves
            nothing. The compact card keeps the rating outside its reserved name block. */}
        <div className={compact
          ? 'mb-1.5 flex min-h-[2.75rem] flex-col justify-between gap-1'
          : `flex min-h-[6.25rem] flex-1 flex-col justify-between ${CATALOG_XL.reservedBlock}`}>
          <p className={compact
            ? 'text-sm font-semibold leading-snug text-text-primary line-clamp-2 transition-colors group-hover:text-primary'
            : `mb-1 text-xs font-semibold leading-snug text-text-primary line-clamp-2 transition-colors group-hover:text-primary ${CATALOG_XL.title}`} title={product.name}>{product.name}</p>
          {compact
            ? lines.length > 0 && <p className="overflow-hidden whitespace-nowrap text-[11px] leading-4 text-text-muted mask-r-from-85%" title={compactLine}>
              {lines.map((spec, i) => (
                <Fragment key={`${i}-${spec}`}>
                  {i > 0 && <span className="font-bold"> • </span>}
                  {spec}
                </Fragment>
              ))}
            </p>
            : <div className={`mb-1 min-h-[2rem] text-[11px] leading-4 text-text-muted ${CATALOG_XL.characteristics}`}>
              {lines.map((spec,i) => <p key={`${i}-${spec}`} className="truncate" title={spec}>{spec}</p>)}
            </div>}
          {!compact && ratingRow(`flex min-h-5 items-center gap-1 text-[11px] ${CATALOG_XL.rating}`)}
        </div>
        {compact && ratingRow('mt-auto flex min-h-5 items-center gap-1 text-[11px]')}
        {compact ? (
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="whitespace-nowrap text-lg font-bold text-text-primary">{formatPrice(product.price)}</p>
            <button type="button" onClick={handleAdd} disabled={add.isPending} className="relative z-20 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-text-secondary transition-colors hover:border-primary hover:text-primary disabled:opacity-60" aria-label={t('product.add_to_cart_named', { name: product.name })}>
              <FiShoppingCart aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <>
            <p className={`mt-1 mb-1.5 whitespace-nowrap text-sm font-bold text-text-primary ${CATALOG_XL.price}`}>{formatPrice(product.price)}</p>
            <button type="button" onClick={handleAdd} disabled={add.isPending} className={`relative z-20 flex h-8 w-full items-center justify-center rounded-md bg-primary-light text-primary transition-colors hover:bg-primary hover:text-white dark:hover:text-[#08090C] pc-hover-icon ${CATALOG_XL.cartButton}`} aria-label={t('product.add_to_cart_named', { name: product.name })}>
              <FiShoppingCart aria-hidden="true" className={`h-4 w-4 ${CATALOG_XL.cartIcon}`} />
            </button>
          </>
        )}
      </div>
    </article>
  )
}
