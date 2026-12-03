import type { QueryClient } from '@tanstack/react-query'
import {
  getGetCartApiV1CartGetQueryKey,
  getGetFavoriteFilterOptionsApiV1FavoritesFiltersGetQueryKey,
  getGetFavoriteProductsApiV1FavoritesProductsGetQueryKey,
  getGetFavoritesApiV1FavoritesGetQueryKey,
  getGetMeApiV1AuthMeGetQueryKey,
  getGetMyReviewApiV1ProductsProductIdReviewsMyGetQueryKey,
  getGetOrdersApiV1CartOrdersGetQueryKey,
  getGetProfileApiV1ProfileGetQueryKey,
  getIsFavoritedApiV1FavoritesProductIdIsFavoritedGetQueryKey,
  getListBuildsApiV1BuildsGetQueryKey,
} from './generated/client'
import { invalidatePath } from '../admin/queryInvalidation'

/**
 * Targeted cache invalidation for the storefront (#20).
 *
 * Every mutation names the queries it actually changes. A bare
 * `queryClient.invalidateQueries()` refetches the whole cache — the public catalog,
 * unrelated orders and other accounts' data — which is both slow and wrong: a
 * failed request then looks like a failure of the mutation the user just made.
 *
 * Two kinds of keys exist here and both must be covered:
 *
 * - generated Orval keys (`['/api/v1/path', params]`), reused through their own
 *   builders rather than hand-written arrays;
 * - hand-written keys of the pages (`['product-reviews', id, sort]`,
 *   `['my-review', id]`, `['favorite', id]`).
 *
 * A dynamic path (an id inside the url) is handled by `invalidatePath`, which
 * compares the first key element as a path prefix. Inventing a key such as
 * `['/api/v1/products', id]` would never match a generated
 * `['/api/v1/products/<slug>']` and would silently do nothing.
 */

const PUBLIC_PRODUCTS_PATH = '/api/v1/products'
const PUBLIC_PROFILE_PATH = '/api/v1/profile'
const PUBLIC_BUILDS_PATH = '/api/v1/builds'
const PUBLIC_FAVORITES_PATH = '/api/v1/favorites'

/**
 * Hand-written keys owned by the storefront pages.
 *
 * They are declared once here so the producers (`ProductPage`, `useProductReviews`)
 * and the invalidators cannot drift apart again: an invalidation key that no
 * query uses is silently useless, which is exactly the defect #20 reported.
 */
export const MY_REVIEW_KEY = (productId: number) => ['my-review', productId] as const
/** Prefix only: TanStack Query matches every `['product-reviews', id, sort]` variant. */
export const PRODUCT_REVIEWS_KEY = (productId: number) => ['product-reviews', productId] as const
export const FAVORITE_KEY = (productId: number) => ['favorite', productId] as const

/** `GET /api/v1/cart` — the single cart the header, page and checkout read. */
export function invalidateCart(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: getGetCartApiV1CartGetQueryKey() })
}

/** `GET /api/v1/cart/orders` — the private order history. */
export function invalidateOrders(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: getGetOrdersApiV1CartOrdersGetQueryKey() })
}

/**
 * Saved builds: the list plus each detail and compatibility/total query.
 *
 * All of them live under `/api/v1/builds/...`, so one path-prefix match covers the
 * generated detail keys without enumerating every id. The public catalog is
 * deliberately not included: saving a build changes nothing a visitor can browse.
 */
export function invalidateSavedBuilds(client: QueryClient): Promise<void> {
  return invalidatePath(client, PUBLIC_BUILDS_PATH)
}

/** The saved-build list only, when a detail did not change. */
export function invalidateSavedBuildList(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: getListBuildsApiV1BuildsGetQueryKey() })
}

/**
 * Reviews of one product (#11, #20).
 *
 * Three families of keys change when a review is created, edited or deleted:
 *
 * - the caller's own review, stored under the **hand-written** key
 *   `['my-review', productId]` used by `ProductPage`. The generated Orval key
 *   (`['/api/v1/products/<id>/reviews/my', …]`) is a *different* key, so
 *   invalidating only that one left the own review stale; both are invalidated so
 *   neither consumer can drift;
 * - the paginated list `['product-reviews', productId, sort]`, matched by prefix so
 *   every cached sorting mode is covered without guessing the sort names;
 * - the public rating/counters of the product and the profile review count.
 *
 * The cart, the order history and the session are deliberately not touched — a
 * review never changes them.
 */
export function invalidateProductReviews(client: QueryClient, productId: number): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: MY_REVIEW_KEY(productId) }),
    client.invalidateQueries({ queryKey: PRODUCT_REVIEWS_KEY(productId) }),
    client.invalidateQueries({ queryKey: getGetMyReviewApiV1ProductsProductIdReviewsMyGetQueryKey(productId) }),
    invalidatePublicProductRating(client),
    invalidateProfileStats(client),
  ]).then(() => undefined)
}

/**
 * Only the caller's own review, when the public list did not change.
 *
 * Same two sources as above: the manual key the page reads and the generated key.
 */
export function invalidateOwnReview(client: QueryClient, productId: number): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: MY_REVIEW_KEY(productId) }),
    client.invalidateQueries({ queryKey: getGetMyReviewApiV1ProductsProductIdReviewsMyGetQueryKey(productId) }),
  ]).then(() => undefined)
}

/**
 * The favourite flag of one product plus the private favourites views.
 *
 * The favourites page has its own list, filter options and counter, all derived
 * from the same favourite rows.
 */
export function invalidateFavorite(client: QueryClient, productId: number): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: FAVORITE_KEY(productId) }),
    client.invalidateQueries({ queryKey: getIsFavoritedApiV1FavoritesProductIdIsFavoritedGetQueryKey(productId) }),
    invalidatePath(client, PUBLIC_FAVORITES_PATH),
    client.invalidateQueries({ queryKey: getGetFavoritesApiV1FavoritesGetQueryKey() }),
    client.invalidateQueries({ queryKey: getGetFavoriteProductsApiV1FavoritesProductsGetQueryKey() }),
    client.invalidateQueries({ queryKey: getGetFavoriteFilterOptionsApiV1FavoritesFiltersGetQueryKey() }),
    invalidateProfileStats(client),
  ]).then(() => undefined)
}

/**
 * Public product data whose content includes the rating/review counters:
 * the detail page, the catalog lists and the search suggestions.
 */
export function invalidatePublicProductRating(client: QueryClient): Promise<void> {
  return invalidatePath(client, PUBLIC_PRODUCTS_PATH)
}

/** The profile counters (orders, reviews, favourites) shown on the account page. */
export function invalidateProfileStats(client: QueryClient): Promise<void> {
  return Promise.all([
    invalidatePath(client, PUBLIC_PROFILE_PATH),
    client.invalidateQueries({ queryKey: getGetProfileApiV1ProfileGetQueryKey() }),
  ]).then(() => undefined)
}

/** The signed-in account itself, after a profile change. */
export function invalidateSession(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: getGetMeApiV1AuthMeGetQueryKey() })
}
