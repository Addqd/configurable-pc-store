import { catalogDisplay } from '../i18n/catalogDisplay'
import { characteristicLines } from '../i18n/characteristics'
import { useTranslation } from 'react-i18next'
import type { EnrichedProduct } from '../data/productDetails'
import { useFormatPrice } from '../utils/useFormatPrice'
import { copyToClipboard } from '../utils/copyToClipboard'
import { notifications } from '../lib/notifications'
import { StarRating } from './StarRating'
import { FiCopy, FiShare2, FiHeart } from 'react-icons/fi'

interface ProductInfoProps {
  product: EnrichedProduct
  quantity: number
  isFavorite: boolean
  favoriteDisabled?: boolean
  buyPending?: boolean
  onQuantityChange: (quantity: number) => void
  onAddToCart: (quantity: number) => void
  onBuyNow: (quantity: number) => void
  onToggleFavorite: () => void
  onShare: () => void
}

export function ProductInfo({
  product,
  quantity,
  isFavorite,
  favoriteDisabled,
  buyPending,
  onQuantityChange,
  onAddToCart,
  onBuyNow,
  onToggleFavorite,
  onShare,
}: ProductInfoProps) {
  const { t, i18n } = useTranslation()
  const formatPrice = useFormatPrice()
  /**
   * Live stock bound for the quantity stepper (#22).
   *
   * A zero-stock product keeps a displayed quantity of 1 but cannot be bought, so
   * the stepper is bounded by at least one to stay usable as a display value.
   */
  const stockLimit = Math.max(1, product.stockQuantity ?? 0)
  const atStockLimit = quantity >= stockLimit
  /** Clamps a requested quantity: never below 1, never above the real stock. */
  const clampQuantity = (next: number) => Math.min(Math.max(1, next), stockLimit)

  const handleCopy = async () => {
    // The shared clipboard helper's real answer decides the notification. Copying
    // an article number carries no private data, so it is intentionally public.
    const copied = await copyToClipboard(product.article)
    if (copied) notifications.info('notifications.clipboard.article_copied', { session: null })
    else notifications.error('notifications.clipboard.article_copy_failed', { session: null })
  }

  const specs = characteristicLines(
    product.characteristics?.filter((row) => row.showInShort),
    product.shortSpecs ?? product.specs,
    { language: i18n.resolvedLanguage ?? 'ru' },
  )

  return (
    <article className="flex min-w-0 flex-col">
      <p className="mb-2 text-sm font-medium text-primary">{catalogDisplay(product.category)}</p>
      <h1 className="text-xl font-bold leading-tight text-text-primary sm:text-2xl">{product.name}</h1>

      <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-primary">
        {specs.map((spec, index) => (
          <span key={`${spec}-${index}`}>
            {spec}
            {index < specs.length - 1 && <span className="mx-1.5 text-text-muted">•</span>}
          </span>
        ))}
      </p>

      <div className="mt-4 flex items-center gap-3">
        <StarRating rating={product.rating} count={product.reviewCount} />
      </div>

      {product.article && <div className="mt-5 flex items-center justify-between gap-3 border-b border-border pb-4">
        <span className="text-sm text-text-secondary">{t('product.spec')}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-text-primary transition-colors hover:text-primary"
          aria-label={t('product.copy_sku', { article: product.article })}
        >
          {product.article}
          <FiCopy className="h-4 w-4 text-text-muted" />
        </button>
      </div>}

      <div className="mt-5">
        <p className="text-sm text-text-secondary">{t('product.price')}</p>
        <p className="mt-1 text-3xl font-bold text-primary">{formatPrice(product.price)}</p>
        <p className={`mt-2 inline-flex items-center gap-2 text-sm font-medium ${product.stockQuantity === 0 ? 'text-text-muted' : 'text-emerald-500'}`}>
          <span className={`h-2.5 w-2.5 rounded-full ${product.stockQuantity === 0 ? 'bg-text-muted' : 'bg-emerald-500'}`} />
          {product.stockQuantity === 0 ? t('product.out_of_stock') : t('product.in_stock')}
        </p>
        <p className="mt-1 text-xs text-text-muted">{t('product.availability_note')}</p>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="inline-flex h-12 shrink-0 items-center self-start overflow-hidden rounded-xl border border-border bg-surface-2">
          <button
            type="button"
            onClick={() => onQuantityChange(Math.max(1, quantity - 1))}
            disabled={quantity <= 1}
            className="flex h-full w-12 items-center justify-center text-lg font-medium text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={t('cart.decrease_named', { name: product.name })}
          >−</button>
          <span className="flex h-full min-w-12 items-center justify-center bg-surface px-3 text-base font-semibold text-text-primary" aria-label={t('cart.quantity_named', { count: quantity })}>
            {quantity}
          </span>
          <button
            type="button"
            onClick={() => onQuantityChange(clampQuantity(quantity + 1))}
            disabled={atStockLimit}
            className="flex h-full w-12 items-center justify-center text-lg font-medium text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={t('cart.increase_named', { name: product.name })}
          >+</button>
        </div>

        <button
          type="button"
          onClick={() => onAddToCart(clampQuantity(quantity))}
          disabled={product.stockQuantity === 0}
          className="flex w-full flex-1 items-center justify-center rounded-xl bg-primary px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-primary-hover dark:text-[#08090C]"
        >
          {t('product.add_to_cart')}
        </button>
      </div>

      <button
        type="button"
        onClick={() => onBuyNow(clampQuantity(quantity))}
        disabled={product.stockQuantity === 0 || buyPending}
        className="mt-3 flex w-full items-center justify-center rounded-xl border border-border px-5 py-3 text-base font-semibold text-text-primary transition-colors hover:bg-surface-3"
      >
        {t('product.buy_now')}
      </button>

      <div className="mt-5 flex items-center justify-around border-t border-border pt-4">
        <button
          type="button"
          onClick={onToggleFavorite}
          disabled={favoriteDisabled}
          className={`inline-flex items-center gap-2 text-sm font-medium transition-colors ${isFavorite ? 'text-rose-500 hover:text-rose-400' : 'text-text-muted hover:text-text-primary'}`}
          aria-pressed={isFavorite}
          aria-label={isFavorite ? t('product.remove_favorite') : t('product.favorite')}
        >
          <FiHeart className={`h-5 w-5 ${isFavorite ? 'fill-current' : ''}`} />
          {isFavorite ? t('product.favorites') : t('product.favorite')}
        </button>
        <button type="button" onClick={onShare} className="inline-flex items-center gap-2 text-sm font-medium text-text-muted hover:text-text-primary" aria-label={t('product.share')}>
          <FiShare2 className="h-5 w-5" /> {t('product.share_label')}
        </button>
      </div>
    </article>
  )
}
