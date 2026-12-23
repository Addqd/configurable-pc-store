import type { QueryClient } from '@tanstack/react-query'
import {
  ADMIN_PRODUCTS_PATH,
  ADMIN_REVIEWS_PATH,
  ADMIN_STATS_PATH,
  PUBLIC_CATALOG_PATH,
  invalidateAfterProductChange,
  invalidateAfterReviewChange,
  invalidatePath,
} from '../../../admin/queryInvalidation'

/**
 * Cache invalidation after a server-authoritative BAO transition.
 *
 * The backend answers every apply/undo with the exact entities the transition
 * really touched (`invalidated`). Only those are refreshed, so an unrelated
 * cached list is not thrown away, and a storefront page derived from the catalog
 * still shows the applied change.
 */
export async function invalidateAfterBaoTransition(
  queryClient: QueryClient,
  invalidated: readonly string[],
): Promise<void> {
  const tokens = new Set(invalidated.map((token) => token.trim()).filter(Boolean))
  if (tokens.size === 0) return

  const tasks: Promise<unknown>[] = []
  const wantsProducts = tokens.has('admin_products') || tokens.has('admin_gallery')
  const touchesProductEntity = [...tokens].some((token) => token.startsWith('product:'))

  if (wantsProducts) {
    // A product write can also change the storefront catalog and the analytics
    // derived from it; characteristic dictionaries of the touched category are
    // unknown here, so every cached dictionary is refreshed.
    tasks.push(invalidateAfterProductChange(queryClient))
  } else if (touchesProductEntity) {
    tasks.push(
      invalidatePath(queryClient, ADMIN_PRODUCTS_PATH),
      invalidatePath(queryClient, PUBLIC_CATALOG_PATH),
    )
  }

  if (tokens.has('admin_reviews')) {
    tasks.push(invalidateAfterReviewChange(queryClient))
  }

  if (tokens.has('admin_analytics') && !touchesProductEntity) {
    tasks.push(invalidatePath(queryClient, ADMIN_STATS_PATH))
  }

  // A review change already refreshes the admin product cards (rating counters).
  if (tokens.has('admin_reviews') && !wantsProducts && !touchesProductEntity) {
    tasks.push(invalidatePath(queryClient, ADMIN_REVIEWS_PATH))
  }

  if (tasks.length === 0) {
    tasks.push(invalidatePath(queryClient, ADMIN_PRODUCTS_PATH))
  }

  await Promise.all(tasks)
}
