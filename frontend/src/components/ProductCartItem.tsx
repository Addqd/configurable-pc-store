import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { characteristicLines } from '../i18n/characteristics'
import type { RegularCartItem } from '../stores/cartStore'
import { useFormatPrice } from '../utils/useFormatPrice'
import { FiX } from 'react-icons/fi'

interface ProductCartItemProps {
  item: RegularCartItem
  onQuantityChange: (id: number, quantity: number) => void
  onRemove: (id: number) => void
  pending?: boolean
}

export function ProductCartItem({ item, onQuantityChange: updateQuantity, onRemove: removeItem, pending }: ProductCartItemProps) {
  const { t, i18n } = useTranslation()
  const formatPrice = useFormatPrice()
  // Structured rows are formatted for the active language; lines persisted before
  // they existed (or demo data) keep their ready-to-render text.
  const specs = characteristicLines(item.characteristics, item.specs, {
    language: i18n.resolvedLanguage ?? 'ru',
  })
  // An inactive existing product keeps its real displayed price and label (#15);
  // it only stops being buyable. The line stays removable.
  const availabilityLabel = item.isAvailable !== false
    ? null
    : t(`cart.${item.unavailableReason === 'inactive' ? 'inactive' : `unavailable_${item.unavailableReason ?? 'missing'}`}`)
  // The stepper never exceeds the live stock the server reported (#22).
  const atStockLimit = typeof item.stockQuantity === 'number' && item.quantity >= item.stockQuantity

  return (
    <article className="flex flex-col gap-4 px-3 py-5 sm:px-4 md:flex-row md:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <img
          src={item.image}
          alt={item.name}
          className="h-28 w-28 shrink-0 rounded-lg bg-surface-3 object-contain sm:h-32 sm:w-36"
        />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold leading-snug text-text-primary sm:text-base">
            {item.name}
          </h2>
          {availabilityLabel && (
            <p className="mt-1 inline-flex items-center rounded-md border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-500">
              {availabilityLabel}
            </p>
          )}
          <p className="mt-1 text-sm leading-relaxed text-text-muted">
            {specs.map((spec, index) => (
              <Fragment key={`${index}-${spec}`}>
                {/* A filled bullet only between specifications: never leading or trailing. */}
                {index > 0 && <span className="px-1.5">•</span>}
                <span>{spec}</span>
              </Fragment>
            ))}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 pl-0 sm:gap-5 md:justify-end">
        <div className="inline-flex h-10 items-center overflow-hidden rounded-lg border border-border bg-surface-2">
          <button
            type="button"
            onClick={() => updateQuantity(item.id, item.quantity - 1)}
            disabled={pending || item.quantity <= 1}
            className="flex h-full w-9 items-center justify-center text-lg text-text-primary hover:bg-surface-3 disabled:cursor-default disabled:opacity-40"
            aria-label={t('cart.decrease_named', { name: item.name })}
          >
            −
          </button>
          <span className="flex h-full min-w-10 items-center justify-center bg-surface px-2 text-sm font-semibold text-text-primary" aria-label={t('cart.quantity_named', { count: item.quantity })}>
            {item.quantity}
          </span>
          <button
            type="button"
            onClick={() => updateQuantity(item.id, item.quantity + 1)}
            disabled={pending || item.isAvailable === false || atStockLimit}
            className="flex h-full w-9 items-center justify-center text-lg text-text-primary hover:bg-surface-3 disabled:cursor-default disabled:opacity-40"
            aria-label={t('cart.increase_named', { name: item.name })}
          >
            +
          </button>
        </div>
        <strong className="min-w-24 text-right text-base font-bold whitespace-nowrap text-text-primary sm:text-lg">
          {formatPrice(item.price * item.quantity)}
        </strong>
        <button
          type="button"
          onClick={() => removeItem(item.id)}
          disabled={pending}
          className="rounded p-1 text-text-muted transition-colors hover:bg-surface-3 hover:text-text-primary"
          aria-label={t('cart.remove_named', { name: item.name })}
        >
          <FiX className="h-5 w-5" />
        </button>
      </div>
    </article>
  )
}
