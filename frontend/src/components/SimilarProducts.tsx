import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion, useReducedMotion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi'
import { getSimilarProductsApiV1ProductsProductIdSimilarGet } from '../api/generated/client'
import { productFromSummary } from '../api/catalogAdapter'
import { CatalogProductCard } from './CatalogProductCard'
import { SimilarProductsSkeleton } from './skeletons/StoreSkeletons'

/** The endpoint never returns more than ten products; the track enforces it too. */
const MAX_SIMILAR_PRODUCTS = 10
/** Card gap, matching `gap-3` on the track. */
const CARD_GAP = 12
/** A drag shorter than this is a click, not a swipe. */
const DRAG_THRESHOLD = 36
/** Horizontal wheel distance that advances one card. */
const WHEEL_STEP = 40
const WHEEL_COOLDOWN_MS = 260
/** Card widths of the track; the same breakpoints define how many cards fit. */
const CARD_WIDTH = 'w-full shrink-0 sm:w-[calc((100%-0.75rem)/2)] md:w-[calc((100%-1.5rem)/3)] lg:w-[calc((100%-2.25rem)/4)]'

/** Cards per view when the browser cannot report a layout (tests, no CSS). */
function fallbackVisibleCount(): number {
  if (typeof window === 'undefined') return 4
  if (window.innerWidth >= 1024) return 4
  if (window.innerWidth >= 768) return 3
  if (window.innerWidth >= 640) return 2
  return 1
}

/**
 * «Похожие товары»: up to ten real products from the similar-products endpoint.
 *
 * The track is translated by exactly one card per arrow click, per drag gesture
 * and per trackpad swipe; it is a transform, not a native scroller, so the snap
 * position is always a whole card. Arrow controls sit in their own symmetric
 * areas with the same padding on all four sides, and they are only rendered when
 * a move in that direction exists.
 */
export function SimilarProducts({ productId }: { productId: number }) {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion()
  const query = useQuery({
    queryKey: ['similar-products', productId],
    queryFn: ({ signal }) => getSimilarProductsApiV1ProductsProductIdSimilarGet(productId, { signal }),
  })
  const products = useMemo(() => {
    // The server already excludes the current product; the track still never
    // repeats a product or exceeds its own limit.
    const seen = new Set<number>([productId])
    return (query.data ?? [])
      .filter(item => { if (seen.has(item.id)) return false; seen.add(item.id); return true })
      .slice(0, MAX_SIMILAR_PRODUCTS)
      .map(productFromSummary)
  }, [query.data, productId])

  const [index, setIndex] = useState(0)
  const [layout, setLayout] = useState({ step: 0, visible: fallbackVisibleCount() })
  const [dragging, setDragging] = useState(false)
  const [dragOffset, setDragOffset] = useState(0)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const previousRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const dragged = useRef(false)
  const arrowClick = useRef<'previous' | 'next' | null>(null)
  const pointer = useRef({ active: false, captured: false, startX: 0 })
  const wheelAt = useRef(0)

  const maxIndex = Math.max(0, products.length - layout.visible)
  // A narrower viewport can hide cards, so the position is re-clamped on every
  // render instead of being kept in sync by an effect.
  const position = Math.min(index, maxIndex)

  // One card step in pixels, measured from the rendered card, so the track snaps
  // to whole cards at every breakpoint instead of relying on a hardcoded width.
  // ResizeObserver reports the initial size too; environments without it keep the
  // breakpoint fallback.
  const measureViewport = useCallback((node: HTMLDivElement | null) => {
    trackRef.current = node
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const card = node.querySelector<HTMLElement>('[data-similar-card]')
      const cardWidth = card?.offsetWidth ?? 0
      if (!cardWidth) {
        setLayout({ step: 0, visible: fallbackVisibleCount() })
        return
      }
      const step = cardWidth + CARD_GAP
      setLayout({ step, visible: Math.max(1, Math.round((node.clientWidth + CARD_GAP) / step)) })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // Clicking the only arrow of a direction hides it; focus moves to the arrow
  // that is still available instead of dropping onto the document body.
  useEffect(() => {
    const arrow = arrowClick.current
    arrowClick.current = null
    if (arrow === 'previous' && position === 0) nextRef.current?.focus()
    if (arrow === 'next' && position >= maxIndex) previousRef.current?.focus()
  }, [position, maxIndex])

  const move = useCallback((delta: number) => {
    setIndex(Math.min(Math.max(position + delta, 0), maxIndex))
  }, [position, maxIndex])

  const followPointer = useCallback((dx: number) => {
    // The track resists beyond its ends instead of leaving the section.
    const beyondStart = position === 0 && dx > 0
    const beyondEnd = position >= maxIndex && dx < 0
    return beyondStart || beyondEnd ? dx * 0.3 : dx
  }, [position, maxIndex])

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointer.current.active) return
    const dx = event.clientX - pointer.current.startX
    pointer.current.active = false
    pointer.current.captured = false
    setDragging(false)
    setDragOffset(0)
    // One gesture advances at most one card.
    if (!dragged.current) return
    if (dx <= -DRAG_THRESHOLD) move(1)
    else if (dx >= DRAG_THRESHOLD) move(-1)
  }

  if (query.isPending) {
    return (
      <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
        <h2 className="mb-4 text-lg font-bold text-text-primary">{t('product.similar.title')}</h2>
        <SimilarProductsSkeleton />
      </section>
    )
  }
  if (query.isError && !query.data) {
    // The rest of the product page keeps working; only this section reports the failure.
    return (
      <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
        <h2 className="mb-4 text-lg font-bold text-text-primary">{t('product.similar.title')}</h2>
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-5 text-sm text-text-muted">
          <span>{t('common.load_error')}</span>
          <button type="button" onClick={() => void query.refetch()}
            className="rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button>
        </div>
      </section>
    )
  }
  // No recommendations is not an error: the section is simply not part of the page.
  if (!products.length) return null

  const showControls = maxIndex > 0
  const transition = { duration: reduceMotion ? 0 : 0.35, ease: 'easeOut' as const }

  return (
    <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
      <h2 className="mb-4 text-lg font-bold text-text-primary">{t('product.similar.title')}</h2>
      <div className="flex items-stretch gap-2">
        {showControls && (
          <div className="flex shrink-0 flex-col justify-center">
            {position > 0 ? (
              // The control area is a square around the button: the same padding on
              // all four sides, mirrored exactly on the other side of the track.
              <div className="p-1.5">
                <button ref={previousRef} type="button" onClick={() => { arrowClick.current = 'previous'; move(-1) }}
                  aria-label={t('product.similar.previous')}
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-secondary transition-colors hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
                  <FiChevronLeft aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
            ) : <div className="h-11 w-11" aria-hidden="true" />}
          </div>
        )}
        <div
          ref={measureViewport}
          data-similar-index={position}
          className={`min-w-0 flex-1 overflow-hidden ${dragging ? 'cursor-grabbing select-none' : 'cursor-grab'}`}
          onPointerDown={event => {
            if (event.button !== 0 || maxIndex === 0) return
            // No pointer capture yet: capturing on pointerdown would retarget the
            // click of a plain card tap away from the card link. Capture starts as
            // soon as the gesture becomes a real drag.
            pointer.current = { active: true, captured: false, startX: event.clientX }
            dragged.current = false
            setDragging(true)
          }}
          onPointerMove={event => {
            const gesture = pointer.current
            if (!gesture.active) return
            const dx = event.clientX - gesture.startX
            if (!gesture.captured && Math.abs(dx) > 6) {
              gesture.captured = true
              dragged.current = true
              try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* unsupported */ }
            }
            if (gesture.captured) setDragOffset(followPointer(dx))
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClickCapture={event => {
            // A finished drag must not navigate to a product or add to the cart.
            if (!dragged.current) return
            event.preventDefault()
            event.stopPropagation()
            dragged.current = false
          }}
          onWheel={event => {
            if (maxIndex === 0) return
            if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || Math.abs(event.deltaX) < WHEEL_STEP) return
            const now = Date.now()
            if (now - wheelAt.current < WHEEL_COOLDOWN_MS) return
            wheelAt.current = now
            move(event.deltaX > 0 ? 1 : -1)
          }}
        >
          <motion.div animate={{ x: -position * layout.step }} transition={transition}>
            <motion.div animate={{ x: dragOffset }} transition={{ duration: dragging || reduceMotion ? 0 : 0.2, ease: 'easeOut' }}>
              <div className="flex gap-3">
                {products.map(product => (
                  <div key={product.id} data-similar-card className={CARD_WIDTH}>
                    <CatalogProductCard product={product} variant="carousel" />
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        </div>
        {showControls && (
          <div className="flex shrink-0 flex-col justify-center">
            {position < maxIndex ? (
              <div className="p-1.5">
                <button ref={nextRef} type="button" onClick={() => { arrowClick.current = 'next'; move(1) }}
                  aria-label={t('product.similar.next')}
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-secondary transition-colors hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
                  <FiChevronRight aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
            ) : <div className="h-11 w-11" aria-hidden="true" />}
          </div>
        )}
      </div>
    </section>
  )
}
