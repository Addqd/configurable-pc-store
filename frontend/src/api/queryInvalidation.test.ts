import { describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  FAVORITE_KEY, MY_REVIEW_KEY, PRODUCT_REVIEWS_KEY,
  invalidateFavorite, invalidateOwnReview, invalidateProductReviews,
} from './queryInvalidation'

const PRODUCT_ID = 7

/** A client whose cache holds one entry per key, with no observers. */
function seededClient(keys: ReadonlyArray<readonly unknown[]>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const key of keys) client.setQueryData(key, { seeded: true })
  return client
}

/** Whether the cached entry for exactly `key` was marked invalidated. */
function invalidated(client: QueryClient, key: readonly unknown[]): boolean {
  return client.getQueryState(key)?.isInvalidated === true
}

const CART = ['/api/v1/cart']
const ORDERS = ['/api/v1/cart/orders']
const SESSION = ['/api/v1/auth/me']
const BUILDS = ['/api/v1/builds']
const PRODUCT_DETAIL = ['/api/v1/products/gpu-1']
const PRODUCT_LIST = ['/api/v1/products', { page: 1 }]
const PROFILE = ['/api/v1/profile']
const GENERATED_OWN_REVIEW = ['/api/v1/products/7/reviews/my']

const reviewSortKey = (sort: string) => [...PRODUCT_REVIEWS_KEY(PRODUCT_ID), sort]

describe('#20 review invalidation targets the keys the pages actually read', () => {
  it('invalidates the manual own-review key used by ProductPage', async () => {
    const client = seededClient([MY_REVIEW_KEY(PRODUCT_ID), CART, ORDERS, SESSION, BUILDS])

    await invalidateProductReviews(client, PRODUCT_ID)

    expect(invalidated(client, MY_REVIEW_KEY(PRODUCT_ID))).toBe(true)
  })

  it('invalidates every cached sorting mode of the paginated review list', async () => {
    const sorts = ['newest', 'oldest', 'rating']
    const client = seededClient([
      MY_REVIEW_KEY(PRODUCT_ID),
      reviewSortKey('newest'),
      reviewSortKey('oldest'),
      reviewSortKey('rating'),
    ])

    await invalidateProductReviews(client, PRODUCT_ID)

    for (const sort of sorts) expect(invalidated(client, reviewSortKey(sort))).toBe(true)
  })

  it('refreshes the public product rating and the profile counters', async () => {
    const client = seededClient([PRODUCT_DETAIL, PRODUCT_LIST, PROFILE])

    await invalidateProductReviews(client, PRODUCT_ID)

    expect(invalidated(client, PRODUCT_DETAIL)).toBe(true)
    expect(invalidated(client, PRODUCT_LIST)).toBe(true)
    expect(invalidated(client, PROFILE)).toBe(true)
  })

  it('never touches the cart, the order history, the session or saved builds', async () => {
    const client = seededClient([MY_REVIEW_KEY(PRODUCT_ID), CART, ORDERS, SESSION, BUILDS])

    await invalidateProductReviews(client, PRODUCT_ID)

    expect(invalidated(client, CART)).toBe(false)
    expect(invalidated(client, ORDERS)).toBe(false)
    expect(invalidated(client, SESSION)).toBe(false)
    expect(invalidated(client, BUILDS)).toBe(false)
  })

  it('also invalidates the generated Orval own-review key', async () => {
    const client = seededClient([GENERATED_OWN_REVIEW])

    await invalidateProductReviews(client, PRODUCT_ID)

    expect(invalidated(client, GENERATED_OWN_REVIEW)).toBe(true)
  })

  it('does not invalidate another product review list', async () => {
    const otherProduct = [...PRODUCT_REVIEWS_KEY(PRODUCT_ID + 1), 'newest']
    const client = seededClient([otherProduct, reviewSortKey('newest')])

    await invalidateProductReviews(client, PRODUCT_ID)

    expect(invalidated(client, otherProduct)).toBe(false)
    expect(invalidated(client, reviewSortKey('newest'))).toBe(true)
  })

  it('no invalidation is ever issued without a filter', async () => {
    const client = seededClient([MY_REVIEW_KEY(PRODUCT_ID), CART])
    const spy = vi.spyOn(client, 'invalidateQueries')

    await invalidateProductReviews(client, PRODUCT_ID)
    await invalidateOwnReview(client, PRODUCT_ID)
    await invalidateFavorite(client, PRODUCT_ID)

    expect(spy.mock.calls.length).toBeGreaterThan(0)
    for (const call of spy.mock.calls) {
      const filters = call[0] as { queryKey?: unknown; predicate?: unknown } | undefined
      // A bare `invalidateQueries()` would refetch the entire cache.
      expect(filters).toBeTruthy()
      expect(filters?.queryKey !== undefined || filters?.predicate !== undefined).toBe(true)
    }
  })
})

describe('#20 own-review-only invalidation', () => {
  it('invalidates the manual own-review key but not the public list', async () => {
    const client = seededClient([
      MY_REVIEW_KEY(PRODUCT_ID),
      reviewSortKey('newest'),
      PRODUCT_DETAIL,
      CART,
    ])

    await invalidateOwnReview(client, PRODUCT_ID)

    expect(invalidated(client, MY_REVIEW_KEY(PRODUCT_ID))).toBe(true)
    expect(invalidated(client, reviewSortKey('newest'))).toBe(false)
    expect(invalidated(client, PRODUCT_DETAIL)).toBe(false)
    expect(invalidated(client, CART)).toBe(false)
  })
})

describe('#20 favourite invalidation stays separate from reviews', () => {
  it('invalidates the favourite views but never the reviews', async () => {
    const client = seededClient([
      FAVORITE_KEY(PRODUCT_ID),
      ['/api/v1/favorites'],
      ['/api/v1/favorites/products'],
      ['/api/v1/favorites/filters'],
      MY_REVIEW_KEY(PRODUCT_ID),
      reviewSortKey('newest'),
    ])

    await invalidateFavorite(client, PRODUCT_ID)

    expect(invalidated(client, FAVORITE_KEY(PRODUCT_ID))).toBe(true)
    expect(invalidated(client, ['/api/v1/favorites'])).toBe(true)
    expect(invalidated(client, ['/api/v1/favorites/products'])).toBe(true)
    expect(invalidated(client, ['/api/v1/favorites/filters'])).toBe(true)
    expect(invalidated(client, MY_REVIEW_KEY(PRODUCT_ID))).toBe(false)
    expect(invalidated(client, reviewSortKey('newest'))).toBe(false)
  })
})
