/**
 * Typed administrative navigation destinations (§8.3).
 *
 * The model never supplies a URL: it returns a closed destination plus validated
 * parameters, and this module is the only place that turns them into an
 * administrative route. Unknown destinations or unsupported parameters are
 * refused instead of being silently dropped.
 */

export type AdminDestination =
  | 'products'
  | 'user'
  | 'reviews'
  | 'events'
  | 'analytics_chart'
  | 'analytics_report'

export interface AdminNavigationBlock {
  kind: 'navigation'
  destination: AdminDestination
  label_key: string
  params: Record<string, unknown>
  state: 'ready' | 'unavailable'
}

const ALLOWED_PARAMS: Record<AdminDestination, readonly string[]> = {
  products: ['q', 'product_id', 'status', 'page', 'page_size', 'category', 'product_type', 'manufacturer', 'sort'],
  user: ['focus_user_id'],
  reviews: ['product_id', 'focus_review_id', 'review_id', 'status', 'source', 'q', 'min_rating', 'max_rating', 'date_from', 'date_to', 'has_reply', 'sort', 'page', 'page_size'],
  events: ['q', 'category', 'outcome', 'event_type', 'actor_user_id', 'target_type', 'target_id', 'date_from', 'date_to', 'page'],
  analytics_chart: ['view', 'product_ids', 'metric', 'date_from', 'date_to', 'granularity', 'focus_product_id'],
  analytics_report: ['view', 'report', 'metric', 'date_from', 'date_to', 'base_from', 'base_to', 'granularity', 'category', 'manufacturer', 'sort', 'sections', 'threshold', 'product_ids', 'focus_product_id'],
}

const BASE_PATHS: Record<AdminDestination, string> = {
  products: '/admin/products',
  user: '/admin/users',
  reviews: '/admin/reviews',
  events: '/admin/events',
  analytics_chart: '/admin/analytics',
  analytics_report: '/admin/analytics',
}

const LABEL_KEYS: Record<AdminDestination, string> = {
  products: 'admin.ai.open_products',
  user: 'admin.ai.open_user',
  reviews: 'admin.ai.open_reviews',
  events: 'admin.ai.open_events',
  analytics_chart: 'admin.ai.open_chart',
  analytics_report: 'admin.ai.open_report',
}

function appendParam(search: URLSearchParams, key: string, value: unknown): void {
  if (value === null || value === undefined || value === '') return
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' || typeof item === 'number') search.append(key, String(item))
    }
    return
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    search.set(key, String(value))
  }
}

/**
 * Build the administrative URL for one typed destination, or `null` when the
 * destination cannot be honoured by the actual page.
 */
export function buildAdminNavigationPath(
  destination: string,
  params: Record<string, unknown>,
): string | null {
  if (!(destination in BASE_PATHS)) return null
  const typed = destination as AdminDestination
  const allowed = ALLOWED_PARAMS[typed]
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) return null
  }
  const search = new URLSearchParams()
  for (const key of allowed) {
    appendParam(search, key, params[key])
  }
  if (typed === 'user' && !search.get('focus_user_id')) return null
  if (typed === 'products' && !search.get('q') && !search.get('product_id')) return null
  // `/admin/reviews` is the general review list; the product editor route keeps
  // a concrete review of one product (`tab=reviews&focus_review_id=...`).
  if (typed === 'reviews' && search.get('product_id') && search.get('focus_review_id')) {
    const productId = String(search.get('product_id'))
    const reviewId = String(search.get('focus_review_id'))
    search.delete('product_id')
    search.delete('focus_review_id')
    search.delete('page')
    const rest = search.toString()
    const target = `/admin/products/${productId}/edit?tab=reviews&focus_review_id=${reviewId}`
    return rest ? `${target}&${rest}` : target
  }
  if (typed.startsWith('analytics') && !['overview', 'products'].includes(search.get('view') ?? '')) {
    return null
  }
  if (typed === 'analytics_chart' && search.get('view') === 'products' && !search.get('product_ids') && !search.get('focus_product_id')) {
    return null
  }
  search.set('page', search.get('page') ?? '1')
  const query = search.toString()
  return query ? `${BASE_PATHS[typed]}?${query}` : BASE_PATHS[typed]
}

/** Administrative URL of one product card (SKU or exact id, inactive included). */
export function productCardAdminPath(card: { sku?: string | null; name: string; product_id: number }): string {
  const search = new URLSearchParams()
  search.set('q', card.sku || card.name)
  search.set('product_id', String(card.product_id))
  search.set('status', 'all')
  search.set('page', '1')
  return `/admin/products?${search.toString()}`
}

export function labelKeyFor(destination: string): string {
  return destination in LABEL_KEYS ? LABEL_KEYS[destination as AdminDestination] : 'admin.ai.open_products'
}
