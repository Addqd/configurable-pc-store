import { catalogDisplay } from '../i18n/catalogDisplay'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { useBuilderStore, type BuilderCategory } from '../stores/builderStore'
import { useListProductsApiV1ProductsGet, getProductApiV1ProductsSlugGet } from '../api/generated/client'
import { productFromSummary, productFromDetail } from '../api/catalogAdapter'
import type { Product } from '../data/product'
import { useFormatPrice } from '../utils/useFormatPrice'
import placeholder from '../assets/placeholder.jpg'
import { FiX, FiSearch, FiCheck } from 'react-icons/fi'
import { BuilderSelectorSkeleton } from './skeletons/BuilderSkeletons'
import { customScrollbarClass } from './ui/custom-scroll-area'
import { useOverlayMotion } from '../lib/modalMotion'

interface BuilderProductSelectorProps { category: BuilderCategory; onClose: () => void }

export function BuilderProductSelector({ category, onClose }: BuilderProductSelectorProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const { enter, exit, shift } = useOverlayMotion()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const setProduct = useBuilderStore((state) => state.setProduct)
  const selected = useBuilderStore((state) => state.selections[category])

  /**
   * Monotonic request sequence (#17).
   *
   * Every selection and every close bumps it. A response whose id no longer
   * matches is a stale answer and must not touch the slot: an `AbortController`
   * alone cannot guarantee that a promise already resolved will not run its
   * continuation.
   */
  const requestSequenceRef = useRef(0)
  /** Whether this modal is still open; flipped synchronously on every close path. */
  const openRef = useRef(true)

  /**
   * The one close path: every exit route goes through it (#17).
   *
   * It is declared before the effects that use it — the Escape handler below reads
   * it while the enclosing render is still initialising — and memoised on the only
   * dependency it has, so the Escape effect re-subscribes exactly when the parent
   * hands over a new `onClose`.
   */
  const requestClose = useCallback(() => {
    openRef.current = false
    requestSequenceRef.current += 1
    onClose()
  }, [onClose])

  useEffect(() => {
    const focusedBeforeOpen = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    inputRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); requestClose(); return }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
        .filter((item) => item.getClientRects().length > 0)
      if (!focusables.length) return
      const first = focusables[0], last = focusables[focusables.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = overflow
      document.removeEventListener('keydown', onKeyDown)
      focusedBeforeOpen?.focus()
    }
  }, [requestClose])

  const query = search.trim().toLocaleLowerCase('ru-RU')
  const results = useListProductsApiV1ProductsGet({ category, q: query || undefined, page_size: 49, page })
  const filtered = (results.data?.items ?? []).map(productFromSummary)
  const hasSearchError = query.length > 0 && !!results.data && filtered.length === 0

  const [error, setError] = useState(false)
  const [selectingProductId, setSelectingProductId] = useState<number | null>(null)

  useEffect(() => {
    // The setup must restore the open flag: React development StrictMode replays
    // setup → cleanup → setup, and the replay's own cleanup has just cleared it.
    openRef.current = true

    return () => {
      // Unmounting invalidates any request that is still in flight.
      openRef.current = false
      requestSequenceRef.current += 1
    }
  }, [])

  const handleSelect = async (product: Product) => {
    const requestId = ++requestSequenceRef.current
    const targetCategory = category
    setError(false)
    setSelectingProductId(product.id)
    try {
      const detail = await getProductApiV1ProductsSlugGet(product.slug)
      // Late answers are dropped silently: no slot change, no toast. The slot is
      // only replaced by the choice the user is actually looking at.
      if (!openRef.current || requestId !== requestSequenceRef.current) return
      if (targetCategory !== category) return
      setProduct(category, productFromDetail(detail))
      requestClose()
    } catch {
      // An error is only reported for the still-current request.
      if (openRef.current && requestId === requestSequenceRef.current) setError(true)
    } finally {
      // The pending marker belongs to the newest request only.
      if (requestId === requestSequenceRef.current) setSelectingProductId(null)
    }
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center overflow-y-auto p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) requestClose() }}>
      <motion.div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-black/60"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: enter }}
        exit={{ opacity: 0, transition: exit }}
      />
      <motion.div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="builder-selector-title"
        className="relative flex w-full max-w-[720px] max-h-[calc(100dvh-32px)] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ opacity: 0, y: shift, transition: exit }}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-6">
          <h2 id="builder-selector-title" className="text-lg font-bold text-text-primary">{t('builder.components.' + category)}</h2>
          <button type="button" onClick={requestClose} aria-label={t('common.close')} className="rounded-lg p-2 text-text-muted hover:bg-surface-3 hover:text-text-primary"><FiX /></button>
        </div>
        <div className="shrink-0 p-4 pb-2 sm:px-6">
          <div className="relative">
            <FiSearch className="absolute left-3 top-3 h-4 w-4 text-text-muted" />
            <input ref={inputRef} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }}
              type="search" placeholder={t('builder.search_placeholder')}
              aria-invalid={hasSearchError}
              aria-describedby={hasSearchError ? 'builder-selector-search-error' : undefined}
              className={`h-10 w-full rounded-lg border bg-surface-2 pl-10 pr-3 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-2 ${hasSearchError ? 'border-red-500 focus:ring-red-500' : 'border-border focus:ring-primary'}`} />
          </div>
          {hasSearchError && (
            <p id="builder-selector-search-error" role="alert" className="mt-2 text-xs text-red-500">
              {t('builder.search_no_results')}
            </p>
          )}
        </div>
        {/* The list has its own fixed desktop height and a permanently scrollable track;
            on short screens it shrinks to remain fully reachable. */}
        <div data-testid="builder-products-scroll" className={`h-[400px] max-h-[calc(100dvh-230px)] min-h-0 shrink overflow-y-scroll overscroll-contain px-4 py-3 sm:px-6 ${customScrollbarClass}`} style={{ scrollbarGutter: 'stable' }}>
          {error || results.isError ? <p role="alert">{t('common.load_error')}</p> : results.isLoading ? <BuilderSelectorSkeleton /> : filtered.length === 0 ? (
            <div className="py-10 text-center text-sm text-text-muted">
              {t('builder.no_results_default')}
              {search && <button type="button" onClick={() => setSearch('')} className="ml-2 text-primary hover:underline">{t('builder.search_reset')}</button>}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((product) => (
                <button type="button" key={product.id} onClick={() => void handleSelect(product)}
                  disabled={selectingProductId === product.id}
                  className={`flex w-full min-w-0 flex-wrap items-center gap-3 rounded-xl border p-3 text-left transition-colors hover:border-primary hover:bg-surface-3 disabled:opacity-70 sm:flex-nowrap ${selected?.id === product.id ? 'border-primary bg-primary/5' : 'border-border'}`}>
                  <img src={product.image || placeholder} alt="" loading="lazy"
                    onError={(event) => { if (event.currentTarget.src !== placeholder) event.currentTarget.src = placeholder }}
                    className="h-14 w-14 shrink-0 rounded-md bg-surface-2 object-contain" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-text-primary">{product.name}</span>
                    <span className="mt-1 block text-xs text-text-muted">{product.specs.slice(0, 3).map((spec) => catalogDisplay(spec)).join(', ')}</span>
                  </span>
                  <span className="whitespace-nowrap text-sm font-bold text-text-primary">{formatPrice(product.price)}</span>
                  {selected?.id === product.id && <FiCheck className="shrink-0 text-primary" aria-label={t('builder.selected')} />}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 justify-end border-t border-border px-4 py-3 sm:px-6">
          {(results.data?.total_pages ?? 1) > 1 && <div className="mr-auto flex items-center gap-3 text-sm text-text-primary">
            <button type="button" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>‹</button>
            <span>{page} / {results.data?.total_pages}</span>
            <button type="button" disabled={page >= (results.data?.total_pages ?? 1)} onClick={() => setPage(value => value + 1)}>›</button>
          </div>}
          <button type="button" onClick={requestClose} className="rounded-lg px-4 py-2 text-sm text-text-primary hover:bg-surface-3">{t('builder.cancel')}</button>
        </div>
      </motion.div>
    </div>
  )
}
