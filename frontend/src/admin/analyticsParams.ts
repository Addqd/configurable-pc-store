import { PRODUCT_STATS_SORTS, readEnum, readPageSize, readPositiveInt, readSearchQuery, readText, type AdminProductStatsSort } from './params'

/**
 * Typed URL state of the analytics pages (§8.3).
 *
 * The navigation action of the administrative assistant opens `/admin/analytics`
 * with a concrete view, product scope, metric, periods and report. Every one of
 * those values must reach the visible controls, the TanStack Query keys and the
 * backend request, and must survive a reload and browser back/forward — so the
 * address is the single source of truth.
 */
export const ANALYTICS_VIEWS = ['overview', 'products'] as const
export type AnalyticsView = (typeof ANALYTICS_VIEWS)[number]

export const ANALYTICS_METRICS = ['units', 'amount'] as const
export type AnalyticsMetric = (typeof ANALYTICS_METRICS)[number]

export const ANALYTICS_GRANULARITIES = ['day', 'month', 'year'] as const
export type AnalyticsGranularity = (typeof ANALYTICS_GRANULARITIES)[number]

export const PRODUCT_STATS_SORTS_UI = [
  'sold_units_desc', 'revenue_desc', 'rating_desc', 'review_count_desc', 'name_asc',
] as const
export type ProductStatsSortValue = (typeof PRODUCT_STATS_SORTS_UI)[number]

export const ANALYTICS_RATINGS = ['', '3', '4', '4.5'] as const

/** Assistant metric vocabulary mapped onto the two chart series. */
const METRIC_ALIASES: Record<string, AnalyticsMetric> = {
  units: 'units',
  amount: 'amount',
  revenue: 'amount',
  sold_units: 'units',
  completed_orders: 'amount',
}

export interface AnalyticsUrlState {
  view: AnalyticsView
  /** Raw metric as it appears in the address; may be an assistant metric name. */
  metricParam: string
  metric: AnalyticsMetric
  dateFrom: string
  dateTo: string
  baseFrom: string
  baseTo: string
  granularity: AnalyticsGranularity | ''
  report: string
  category: string
  manufacturer: string
  rating: string
  q: string
  sort: ProductStatsSortValue
  sections: string[]
  threshold: number
  productIds: number[]
  focusProductId: number
  page: number
  pageSize: number
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** A real calendar date, otherwise an empty value instead of a guessed range. */
export function readAnalyticsDate(params: URLSearchParams, key: string): string {
  const value = readText(params, key)
  if (!ISO_DATE.test(value)) return ''
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toISOString().slice(0, 10) === value ? value : ''
}

function readProductIds(params: URLSearchParams): number[] {
  const ids: number[] = []
  for (const raw of params.getAll('product_ids')) {
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value <= 0) continue
    if (!ids.includes(value)) ids.push(value)
  }
  return ids
}

export function readAnalyticsState(params: URLSearchParams): AnalyticsUrlState {
  const metricParam = readText(params, 'metric').trim().toLowerCase()
  const metric = METRIC_ALIASES[metricParam] ?? 'units'
  const rawSort = readEnum(params, 'sort', PRODUCT_STATS_SORTS, '' as AdminProductStatsSort | '')
  const sort = (PRODUCT_STATS_SORTS_UI as readonly string[]).includes(rawSort)
    ? (rawSort as ProductStatsSortValue)
    : 'sold_units_desc'
  const sections = params
    .getAll('sections')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return {
    view: readEnum(params, 'view', ANALYTICS_VIEWS, 'overview'),
    metricParam,
    metric,
    dateFrom: readAnalyticsDate(params, 'date_from'),
    dateTo: readAnalyticsDate(params, 'date_to'),
    baseFrom: readAnalyticsDate(params, 'base_from'),
    baseTo: readAnalyticsDate(params, 'base_to'),
    granularity: readEnum(params, 'granularity', ANALYTICS_GRANULARITIES, '' as AnalyticsGranularity | '') as
      | AnalyticsGranularity
      | '',
    report: readText(params, 'report').trim(),
    category: readText(params, 'category'),
    manufacturer: readText(params, 'manufacturer'),
    rating: readEnum(params, 'min_rating', ANALYTICS_RATINGS, ''),
    q: readSearchQuery(params),
    sort,
    sections,
    threshold: readPositiveInt(params, 'threshold', 0),
    productIds: readProductIds(params),
    focusProductId: readPositiveInt(params, 'focus_product_id', 0),
    page: readPositiveInt(params, 'page', 1),
    pageSize: readPageSize(params),
  }
}

export type AnalyticsPatch = Record<string, string | number | string[] | number[] | undefined | null>

/**
 * Applies a patch to the address, dropping empty values and keeping the order
 * of repeated `product_ids` / `sections`.
 */
export function withAnalyticsParams(
  current: URLSearchParams,
  patch: AnalyticsPatch,
): URLSearchParams {
  const params = new URLSearchParams(current)
  for (const [key, value] of Object.entries(patch)) {
    params.delete(key)
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item))
      continue
    }
    params.set(key, String(value))
  }
  return params
}

/** Metric the report projection understands (`revenue` by default). */
export function reportMetric(state: AnalyticsUrlState): string {
  return state.metricParam || 'revenue'
}

/** Sections requested from the report projection for one destination. */
export function reportSections(state: AnalyticsUrlState): string[] {
  if (state.sections.length > 0) return state.sections
  if (state.report === 'period_comparison') return ['period_comparison']
  if (state.report === 'assortment') return ['assortment']
  if (state.report === 'prices') return ['product_performance']
  if (state.report === 'products') return ['product_performance']
  return ['sales_overview']
}

export function sortLabelKey(sort: ProductStatsSortValue): string {
  switch (sort) {
    case 'revenue_desc':
      return 'admin.analytics.sort_revenue_desc'
    case 'rating_desc':
      return 'admin.analytics.sort_rating_desc'
    case 'review_count_desc':
      return 'admin.analytics.sort_review_desc'
    case 'name_asc':
      return 'admin.analytics.sort_name_asc'
    default:
      return 'admin.analytics.sort_sold_desc'
  }
}
