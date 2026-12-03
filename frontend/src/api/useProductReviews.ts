import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { getProductReviewsApiV1ProductsProductIdReviewsGet } from './generated/client'
import { PRODUCT_REVIEWS_KEY } from './queryInvalidation'
import type { PaginatedReviewsOut } from './generated/model'
import type { ReviewSort } from '../components/ProductReviews'
import {
  INITIAL_VISIBLE_REVIEWS,
  REVIEW_BATCH,
  REVIEW_PAGES_PER_CLICK,
  REVIEW_PAGE_SIZE,
} from '../data/reviewPaging'

type ReviewPage = PaginatedReviewsOut

interface RevealState {
  sort: ReviewSort
  count: number
  error: boolean
}

interface ExpansionRequest {
  id: number
  /** Pagination sequence the request belongs to; a sort change starts a new one. */
  sequence: number
}

export interface ProductReviewsState {
  /** Published reviews loaded so far, in server order, without duplicates. */
  reviews: ReviewPage['items']
  /** How many of the loaded reviews are currently revealed. */
  visibleCount: number
  /** The first page has settled successfully at least once. */
  loaded: boolean
  /** Number of published reviews the server reports in total. */
  total: number
  /** Average rating of every published review, not only the loaded ones. */
  averageRating: number
  /** True while more reviews exist on the server. */
  hasMore: boolean
  /** The first page is still loading, so the list has nothing to show yet. */
  loading: boolean
  /** The first page failed: the list must not claim there are no reviews. */
  error: boolean
  loadingMore: boolean
  moreError: boolean
  showMore: () => Promise<void>
  retry: () => void
}

const freshReveal = (sort: ReviewSort): RevealState => ({
  sort,
  count: INITIAL_VISIBLE_REVIEWS,
  error: false,
})

const loadedItems = (pages: ReviewPage[] | undefined): ReviewPage['items'] => {
  if (!pages?.length) return []
  const seen = new Set<number>()
  const items: ReviewPage['items'] = []
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  return items
}

/**
 * Server-side paginated and sorted review list.
 *
 * The query is keyed by product and sorting mode, so switching the sort starts a
 * clean pagination sequence instead of mixing orders. Only the first page is
 * requested on mount; each «show more» asks for up to two more pages and reveals
 * them as one batch, so the user never sees an intermediate +5 step. A failed
 * next-page request keeps the already loaded reviews and exposes an error state.
 *
 * Every sort change opens a new sequence: it resets the visible count to one page
 * (also when the user comes back to a mode that was expanded earlier) and voids
 * the request tracking of the previous mode. Sequences make a late response from
 * an abandoned mode harmless: it can neither raise the revealed count, nor report
 * an error, nor clear the pending state of the mode now on screen. Cached pages
 * are kept; only the revealed slice starts over.
 */
export function useProductReviews(productId: number, sort: ReviewSort): ProductReviewsState {
  const [reveal, setReveal] = useState<RevealState>(() => freshReveal(sort))
  const [sequence, setSequence] = useState(0)
  const [expansion, setExpansion] = useState<ExpansionRequest | null>(null)

  // A different sorting mode is a different pagination sequence. Adjusting state
  // during render is React's documented pattern for state derived from a prop
  // (see `useSyncedDraft`), so the previous mode's count and expansion error are
  // never on screen, not even for one frame.
  if (reveal.sort !== sort) {
    setReveal(freshReveal(sort))
    setSequence(value => value + 1)
  }

  const query = useInfiniteQuery({
    queryKey: [...PRODUCT_REVIEWS_KEY(productId), sort],
    queryFn: ({ pageParam, signal }) => getProductReviewsApiV1ProductsProductIdReviewsGet(
      productId,
      { page: pageParam, page_size: REVIEW_PAGE_SIZE, sort },
      { signal },
    ),
    initialPageParam: 1,
    getNextPageParam: lastPage => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })

  // Latest-value mirror for the async expansion, synced after every render (the
  // same pattern as `useSyncedDraft`), so a click never reads a stale render.
  const latest = useRef({ reveal, sequence, data: query.data, fetchNextPage: query.fetchNextPage })
  useEffect(() => {
    latest.current = { reveal, sequence, data: query.data, fetchNextPage: query.fetchNextPage }
  })

  const mountedRef = useRef(true)
  const inflight = useRef<ExpansionRequest | null>(null)
  const requestCounter = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      // A response that lands after unmount is dropped, not rendered.
      mountedRef.current = false
      inflight.current = null
    }
  }, [])

  const reviews = useMemo(() => loadedItems(query.data?.pages), [query.data])
  const total = query.data?.pages[0]?.total ?? 0
  const averageRating = query.data?.pages[0]?.average_rating ?? 0

  const showMore = useCallback(async () => {
    const active = latest.current
    // One expansion at a time per sequence: a request left over from an earlier
    // sorting mode has another sequence and never blocks this one.
    if (inflight.current?.sequence === active.sequence) return
    requestCounter.current += 1
    const request: ExpansionRequest = { id: requestCounter.current, sequence: active.sequence }
    const requestSort = active.reveal.sort
    const requestNextPage = active.fetchNextPage
    inflight.current = request
    setExpansion(request)
    setReveal(current => (current.error ? { ...current, error: false } : current))

    const isActive = () => mountedRef.current
      && latest.current.sequence === request.sequence
      && inflight.current?.id === request.id

    try {
      let loaded = loadedItems(active.data?.pages).length
      let serverTotal = active.data?.pages[0]?.total ?? 0
      const limit = Math.min(active.reveal.count + REVIEW_BATCH, serverTotal || active.reveal.count + REVIEW_BATCH)
      for (let attempt = 0; attempt < REVIEW_PAGES_PER_CLICK && loaded < limit; attempt += 1) {
        if (!isActive()) return
        const result = await requestNextPage({ throwOnError: true })
        loaded = loadedItems(result.data?.pages).length
        serverTotal = result.data?.pages[0]?.total ?? serverTotal
        if (!result.hasNextPage) break
      }
      if (!isActive()) return
      setReveal(current => (current.sort !== requestSort ? current : {
        ...current,
        count: Math.min(current.count + REVIEW_BATCH, loaded, serverTotal || loaded),
        error: false,
      }))
    } catch {
      // Already visible reviews stay exactly as they are; the control offers retry.
      if (isActive()) setReveal(current => (current.sort === requestSort ? { ...current, error: true } : current))
    } finally {
      if (inflight.current?.id === request.id) inflight.current = null
      if (mountedRef.current) setExpansion(current => (current?.id === request.id ? null : current))
    }
  }, [])

  const retry = useCallback(() => { void query.refetch() }, [query])

  return {
    reviews,
    visibleCount: reveal.count,
    loaded: query.data !== undefined,
    total,
    averageRating,
    hasMore: reveal.count < total,
    loading: query.isPending,
    // A failed next page is a load-more problem, not an empty review list.
    error: query.isError && reviews.length === 0,
    // A pending expansion only belongs to the mode that started it.
    loadingMore: expansion !== null && expansion.sequence === sequence,
    moreError: reveal.error,
    showMore,
    retry,
  }
}
