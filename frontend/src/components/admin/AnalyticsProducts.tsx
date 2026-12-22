import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { FiSearch, FiStar } from 'react-icons/fi'
import {
  useGetProductOptionsApiV1AdminProductOptionsGet,
  useGetProductStatsApiV1AdminStatsProductsGet,
} from '../../api/generated/client'
import {
  adminErrorText, formatMoney, formatNumber, formatRating, isoDate, monthsAgoStart, MAX_SEARCH_LENGTH,
} from '../../admin/params'
import {
  type AnalyticsPatch, type AnalyticsUrlState, type ProductStatsSortValue,
} from '../../admin/analyticsParams'
import { useSyncedDraft } from '../../utils/useSyncedDraft'
import { AdminEmpty, AdminError } from '../../components/admin/AdminFeedback'
import { AdminInlineValueSkeleton, AdminTableSkeleton } from '../../components/skeletons/AdminSkeletons'
import { AdminPagination } from '../../components/admin/AdminPagination'
import { ProductStatsDialog } from './ProductStatsDialog'
import {
  adminControl, adminSecondaryButton, adminSelect, adminTableHead, adminTableHeadCell, adminTableCell,
} from './adminStyles'
import { Select } from '../ui/select'

type Period = 'all' | '6m' | '12m'
type SortValue = ProductStatsSortValue

function rangeFor(period: Period): { date_from?: string; date_to?: string } {
  if (period === 'all') return {}
  const months = period === '6m' ? 6 : 12
  return { date_from: monthsAgoStart(months), date_to: isoDate(new Date()) }
}

/** The preset matching the dates in the address, or a real custom range. */
function presetFor(state: AnalyticsUrlState): Period | 'custom' {
  if (!state.dateFrom && !state.dateTo) return 'all'
  for (const preset of ['6m', '12m'] as const) {
    const range = rangeFor(preset)
    if (range.date_from === state.dateFrom && range.date_to === state.dateTo) return preset
  }
  return 'custom'
}

export function AnalyticsProducts({
  state,
  onPatch,
}: {
  state: AnalyticsUrlState
  onPatch: (patch: AnalyticsPatch) => void
}) {
  const { t } = useTranslation()
  const period = presetFor(state)
  const [searchDraft, setSearchDraft] = useSyncedDraft(state.q, (value) => {
    onPatch({ q: value, page: 1 })
  })
  const query = state.q
  const category = state.category
  const manufacturer = state.manufacturer
  const rating = state.rating
  const sort: SortValue = state.sort
  const page = state.page
  const pageSize = state.pageSize
  const selected = state.focusProductId > 0 ? state.focusProductId : null
  const range = useMemo(
    () =>
      period === 'custom'
        ? { date_from: state.dateFrom || undefined, date_to: state.dateTo || undefined }
        : rangeFor(period),
    [period, state.dateFrom, state.dateTo],
  )

  const options = useGetProductOptionsApiV1AdminProductOptionsGet()
  const stats = useGetProductStatsApiV1AdminStatsProductsGet({
    page,
    page_size: pageSize,
    q: query || undefined,
    category: category || undefined,
    manufacturer: manufacturer || undefined,
    min_rating: rating ? Number(rating) : undefined,
    date_from: range.date_from,
    date_to: range.date_to,
    sort,
  })

  const total = stats.data?.total ?? 0
  const totalPages = stats.data?.total_pages ?? 1

  const reset = () => {
    onPatch({
      q: undefined, category: undefined, manufacturer: undefined, min_rating: undefined,
      sort: undefined, page: 1,
    })
  }

  const hasFilters = Boolean(query || category || manufacturer || rating) || sort !== 'sold_units_desc'

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-text-primary">{t('admin.analytics.products_title')}</h2>
          <p className="mt-1 text-sm text-text-secondary">{t('admin.analytics.products_hint')}</p>
        </div>
        <label className="relative">
          <span className="sr-only">{t('admin.analytics.period')}</span>
          <Select
            value={period}
            onChange={(next) => {
              if (next === 'custom') return
              const nextRange = rangeFor(next as Period)
              onPatch({ date_from: nextRange.date_from, date_to: nextRange.date_to, page: 1 })
            }}
            options={[
              ...(period === 'custom'
                ? [{ value: 'custom', label: `${state.dateFrom} — ${state.dateTo}` }]
                : []),
              { value: 'all', label: t('admin.analytics.period_all') },
              { value: '6m', label: t('admin.analytics.period_6m') },
              { value: '12m', label: t('admin.analytics.period_12m') },
            ]}
            className={`${adminSelect} w-auto min-w-[190px] pl-10`}
            aria-label={t('admin.analytics.period')}
          />
          <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" />
          </svg>
        </label>
      </div>

      <div className="relative mt-4">
        <FiSearch className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
        <input
          type="search"
          value={searchDraft}
          maxLength={MAX_SEARCH_LENGTH}
          onChange={(event) => setSearchDraft(event.target.value)}
          placeholder={t('admin.analytics.products_search')}
          aria-label={t('admin.analytics.products_search')}
          className={`${adminControl} pl-10`}
        />
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label>
          <span className="mb-1.5 block text-sm text-text-secondary">{t('admin.analytics.category_filter')}</span>
          <span className="block">
          <Select
            value={category}
            onChange={(next) => onPatch({ category: next, page: 1 })}
            options={[
              { value: '', label: t('admin.analytics.all_categories') },
              ...(options.data?.categories ?? []).map(({ category: item }) => ({ value: item.slug, label: item.name })),
            ]}
            className={adminSelect}
            aria-label={t('admin.analytics.category_filter')}
          />
          </span>
        </label>
        <label>
          <span className="mb-1.5 block text-sm text-text-secondary">{t('admin.analytics.manufacturer_filter')}</span>
          <span className="block">
          <Select
            value={manufacturer}
            onChange={(next) => onPatch({ manufacturer: next, page: 1 })}
            options={[
              { value: '', label: t('admin.analytics.all_manufacturers') },
              ...(options.data?.manufacturers ?? []).map((item) => ({ value: item.slug, label: item.name })),
            ]}
            className={adminSelect}
            aria-label={t('admin.analytics.manufacturer_filter')}
          />
          </span>
        </label>
        <label>
          <span className="mb-1.5 block text-sm text-text-secondary">{t('admin.analytics.rating_filter')}</span>
          <span className="block">
          <Select
            value={rating}
            onChange={(next) => onPatch({ min_rating: next, page: 1 })}
            options={[
              { value: '', label: t('admin.analytics.rating_all') },
              { value: '3', label: t('admin.analytics.rating_30') },
              { value: '4', label: t('admin.analytics.rating_40') },
              { value: '4.5', label: t('admin.analytics.rating_45') },
            ]}
            className={adminSelect}
            aria-label={t('admin.analytics.rating_filter')}
          />
          </span>
        </label>
        <label>
          <span className="mb-1.5 block text-sm text-text-secondary">{t('admin.analytics.sort_filter')}</span>
          <span className="block">
          <Select
            value={sort}
            onChange={(next) => onPatch({ sort: next, page: 1 })}
            options={[
              { value: 'sold_units_desc', label: t('admin.analytics.sort_sold_desc') },
              { value: 'revenue_desc', label: t('admin.analytics.sort_revenue_desc') },
              { value: 'rating_desc', label: t('admin.analytics.sort_rating_desc') },
              { value: 'review_count_desc', label: t('admin.analytics.sort_review_desc') },
              { value: 'name_asc', label: t('admin.analytics.sort_name_asc') },
            ]}
            className={adminSelect}
            aria-label={t('admin.analytics.sort_filter')}
          />
          </span>
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="inline-flex items-center gap-2 text-sm text-text-secondary">
          <svg className="h-4 w-4 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
          </svg>
          {stats.isLoading ? <AdminInlineValueSkeleton className="h-4 w-28" /> : t('admin.analytics.found', { count: total })}
        </span>
        <button
          type="button"
          onClick={reset}
          disabled={!hasFilters}
          className={`${adminSecondaryButton} h-9 rounded-full px-4 text-sm disabled:opacity-50`}
        >
          {t('admin.analytics.reset')}
        </button>
      </div>

      <div className="mt-3">
        {stats.isError ? (
          <AdminError message={adminErrorText(stats.error)} onRetry={() => void stats.refetch()} compact />
        ) : stats.isLoading ? (
          <AdminTableSkeleton
            columns={[
              { widthClass: 'w-[34%]', contentClass: 'h-4 w-2/3' },
              { widthClass: 'w-[14%]', contentClass: 'h-4 w-12' },
              { widthClass: 'w-[17%]', contentClass: 'h-4 w-20' },
              { widthClass: 'w-[16%]', contentClass: 'h-4 w-14' },
              { contentClass: 'h-4 w-12' },
            ]}
            rows={6}
          />
        ) : total === 0 ? (
          <AdminEmpty title={t('admin.analytics.empty_title')} description={t('admin.analytics.empty_desc')} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead>
                  <tr className={adminTableHead}>
                    <th scope="col" className={`${adminTableHeadCell} w-[34%]`}>{t('admin.analytics.col_product')}</th>
                    <th scope="col" className={`${adminTableHeadCell} w-[14%]`}>{t('admin.analytics.col_sold')}</th>
                    <th scope="col" className={`${adminTableHeadCell} w-[17%]`}>{t('admin.analytics.col_revenue')}</th>
                    <th scope="col" className={`${adminTableHeadCell} w-[16%]`}>{t('admin.analytics.col_rating')}</th>
                    <th scope="col" className={adminTableHeadCell}>{t('admin.analytics.col_reviews')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.data?.items.map((product) => (
                    <tr key={product.id} className="border-b border-border last:border-0">
                      <td className={adminTableCell}>
                        <button
                          type="button"
                          onClick={() => onPatch({ focus_product_id: product.id })}
                          className="text-left text-sm font-semibold text-primary hover:underline"
                          aria-label={t('admin.analytics.open_product', { name: product.name })}
                        >
                          {product.name}
                        </button>
                        <p className="mt-0.5 text-xs text-text-muted">{product.sku ?? t('admin.products.no_sku')}</p>
                      </td>
                      <td className={`${adminTableCell} text-sm text-text-primary`}>{formatNumber(product.sold_units ?? 0)}</td>
                      <td className={`${adminTableCell} whitespace-nowrap text-sm text-text-primary`}>{formatMoney(product.revenue ?? 0)}</td>
                      <td className={adminTableCell}>
                        <span className="inline-flex items-center gap-1.5 text-sm text-text-primary">
                          <FiStar className="h-4 w-4 text-amber-400" aria-hidden="true" />
                          {(product.review_count ?? 0) > 0 ? formatRating(product.average_rating ?? 0) : '—'}
                        </span>
                      </td>
                      <td className={`${adminTableCell} text-sm text-text-primary`}>{formatNumber(product.review_count ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4">
              <AdminPagination
                page={page}
                pageSize={pageSize}
                total={total}
                totalPages={totalPages}
                onPageChange={(next) => onPatch({ page: next })}
                onPageSizeChange={(size) => onPatch({ page_size: size, page: 1 })}
              />
            </div>
          </>
        )}
      </div>

      <ProductStatsDialog
        productId={selected}
        dateFrom={range.date_from}
        dateTo={range.date_to}
        onClose={() => onPatch({ focus_product_id: undefined })}
      />
    </div>
  )
}
