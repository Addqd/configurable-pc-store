import { useCallback, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { getProductReviewsApiV1ProductsProductIdReviewsGet } from './generated/client'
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
 */
export function useProductReviews(productId: number, sort: ReviewSort): ProductReviewsState {
  const [reveal, setReveal] = useState<RevealState>({
    sort,
    count: INITIAL_VISIBLE_REVIEWS,
    error: false,
  })
  const [loadingMore, setLoadingMore] = useState(false)
  const pending = useRef(false)
  const query = useInfiniteQuery({
    queryKey: ['product-reviews', productId, sort],
    queryFn: ({ pageParam, signal }) => getProductReviewsApiV1ProductsProductIdReviewsGet(
      productId,
      { page: pageParam, page_size: REVIEW_PAGE_SIZE, sort },
      { signal },
    ),
    initialPageParam: 1,
    getNextPageParam: lastPage => (lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined),
  })
  // The visible count belongs to one sorting mode: a different sort is showing
  // its own first page, so the previous count must not extend it.
  const state = reveal.sort === sort ? reveal : { sort, count: INITIAL_VISIBLE_REVIEWS, error: false }
  const reviews = useMemo(() => loadedItems(query.data?.pages), [query.data])
  const total = query.data?.pages[0]?.total ?? 0
  const averageRating = query.data?.pages[0]?.average_rating ?? 0
  const loading = query.isPending

  const showMore = useCallback(async () => {
    if (pending.current) return
    pending.current = true
    setLoadingMore(true)
    setReveal(current => ({ ...current, error: false }))
    try {
      let loaded = loadedItems(query.data?.pages).length
      let serverTotal = query.data?.pages[0]?.total ?? 0
      const target = Math.min(state.count + REVIEW_BATCH, serverTotal || state.count + REVIEW_BATCH)
      for (let request = 0; request < REVIEW_PAGES_PER_CLICK && loaded < target; request += 1) {
        const result = await query.fetchNextPage({ throwOnError: true })
        loaded = loadedItems(result.data?.pages).length
        serverTotal = result.data?.pages[0]?.total ?? serverTotal
        if (!result.hasNextPage) break
      }
      setReveal(current => ({
        sort,
        count: Math.min(current.count + REVIEW_BATCH, loaded, serverTotal || loaded),
        error: false,
      }))
    } catch {
      // Already visible reviews stay exactly as they are; the control offers retry.
      setReveal(current => ({ ...current, sort, error: true }))
    } finally {
      pending.current = false
      setLoadingMore(false)
    }
  }, [query, sort, state.count])

  const retry = useCallback(() => { void query.refetch() }, [query])

  return {
    reviews,
    visibleCount: state.count,
    loaded: query.data !== undefined,
    total,
    averageRating,
    hasMore: state.count < total,
    loading,
    // A failed next page is a load-more problem, not an empty review list.
    error: query.isError && reviews.length === 0,
    loadingMore,
    moreError: state.error,
    showMore,
    retry,
  }
}
