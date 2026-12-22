import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { FiEdit2, FiSearch } from 'react-icons/fi'
import { useListReviewsApiV1AdminReviewsGet } from '../../api/generated/client'
import type { AdminReviewOut } from '../../api/generated/model'
import { AdminLayout } from '../../components/admin/AdminLayout'
import { AdminPagination } from '../../components/admin/AdminPagination'
import { AdminEmpty, AdminError } from '../../components/admin/AdminFeedback'
import { AdminTableSkeleton } from '../../components/skeletons/AdminSkeletons'
import { ReviewEditor } from '../../components/admin/ReviewEditor'
import { StarsDisplay } from '../../components/admin/Stars'
import {
  adminCard, adminControl, adminSecondaryButton, adminSelect, adminTableHead, adminTableHeadCell,
  adminTableCell,
} from '../../components/admin/adminStyles'
import { Select } from '../../components/ui/select'
import { useDebouncedValue } from '../../utils/useDebouncedValue'
import { useSyncedDraft } from '../../utils/useSyncedDraft'
import {
  adminErrorText, MAX_SEARCH_LENGTH, REVIEW_SORTS, readEnum, readPageSize, readPositiveInt,
  readSearchQuery, readText, withParams, type AdminReviewSort,
} from '../../admin/params'

const STATUSES = ['all', 'published', 'unpublished'] as const
const SOURCES = ['all', 'user', 'admin'] as const
const RATINGS = ['', '5', '4', '3', '2', '1'] as const
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Reads a real ISO calendar date. A value that does not exist (for example
 * `2026-13-99`) is ignored instead of being sent to the API.
 */
function readIsoDate(params: URLSearchParams, key: string): string {
  const value = readText(params, key)
  if (!ISO_DATE.test(value)) return ''
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toISOString().slice(0, 10) === value ? value : ''
}

type EditorState =
  | { id: string; mode: 'edit'; review: AdminReviewOut; productId: number }
  | null

let editorSequence = 0
const nextEditorId = () => `general-review-editor-${++editorSequence}`

/**
 * The general administrative review list (`/admin/reviews`).
 *
 * Every filter lives in the URL, so opening a link from the administrator chat,
 * reloading the page, or navigating back and forward reproduces exactly the same
 * selection. Filters are sent to the server before pagination; a concrete
 * `focus_review_id` is resolved separately, so it is revealed even when it is not
 * on the current page.
 */
export function AdminReviewsPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()

  const urlQuery = readSearchQuery(searchParams)
  const [searchDraft, setSearchDraft] = useSyncedDraft(urlQuery, (value) => {
    setSearchParams((current) => withParams(current, { q: value, page: 1 }), { replace: true })
  })
  const debouncedQuery = useDebouncedValue(urlQuery, 300)

  const page = readPositiveInt(searchParams, 'page', 1)
  const pageSize = readPageSize(searchParams)
  const productId = readPositiveInt(searchParams, 'product_id', 0)
  const focusedReviewId = readPositiveInt(searchParams, 'focus_review_id', 0)
  const status = readEnum(searchParams, 'status', STATUSES, 'all')
  const source = readEnum(searchParams, 'source', SOURCES, 'all')
  const sort = readEnum<AdminReviewSort>(searchParams, 'sort', REVIEW_SORTS, 'displayed_desc')
  const minRating = readEnum(searchParams, 'min_rating', RATINGS, '')
  const maxRating = readEnum(searchParams, 'max_rating', RATINGS, '')
  const dateFrom = readIsoDate(searchParams, 'date_from')
  const dateTo = readIsoDate(searchParams, 'date_to')
  const reply = readEnum(searchParams, 'has_reply', ['all', 'false', 'true'] as const, 'all')

  const reviews = useListReviewsApiV1AdminReviewsGet({
    page,
    page_size: pageSize,
    product_id: productId || undefined,
    q: debouncedQuery || undefined,
    status,
    source,
    sort,
    min_rating: minRating ? Number(minRating) : undefined,
    max_rating: maxRating ? Number(maxRating) : undefined,
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
    has_reply: reply === 'all' ? undefined : reply === 'true',
  })

  // Addressed read of the requested review: independent of the current page.
  const focused = useListReviewsApiV1AdminReviewsGet(
    { review_id: focusedReviewId, page: 1, page_size: 1 },
    { query: { enabled: focusedReviewId > 0, retry: false } },
  )

  const [editor, setEditor] = useState<EditorState>(null)
  const focusedReview = focused.data?.items?.[0] ?? null

  // A concrete `focus_review_id` reveals that review immediately.
  useEffect(() => {
    if (!focusedReviewId || !focusedReview) return
    setEditor((current) => {
      if (current?.mode === 'edit' && current.review.id === focusedReview.id) return current
      return {
        id: nextEditorId(),
        mode: 'edit',
        review: focusedReview,
        productId: focusedReview.product_id,
      }
    })
  }, [focusedReviewId, focusedReview])

  const total = reviews.data?.total ?? 0
  const totalPages = reviews.data?.total_pages ?? 1
  useEffect(() => {
    if (!reviews.data) return
    if (page > totalPages) {
      setSearchParams((current) => withParams(current, { page: totalPages }), { replace: true })
    }
  }, [reviews.data, page, totalPages, setSearchParams])

  const setFilter = (next: Record<string, string | number | undefined | null>) => {
    setSearchParams((current) => withParams(current, { ...next, page: 1 }), { replace: true })
  }

  const hasFilters = useMemo(
    () =>
      Boolean(
        urlQuery ||
          productId ||
          status !== 'all' ||
          source !== 'all' ||
          minRating ||
          maxRating ||
          dateFrom ||
          dateTo ||
          reply !== 'all',
      ),
    [urlQuery, productId, status, source, minRating, maxRating, dateFrom, dateTo, reply],
  )

  const resetFilters = () => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current)
        for (const key of [
          'q', 'product_id', 'status', 'source', 'min_rating', 'max_rating',
          'date_from', 'date_to', 'has_reply', 'sort', 'page',
        ]) {
          params.delete(key)
        }
        return params
      },
      { replace: true },
    )
  }

  const openEditor = (review: AdminReviewOut) => {
    setEditor({ id: nextEditorId(), mode: 'edit', review, productId: review.product_id })
  }

  const closeEditor = (editorId: string) => {
    setEditor((current) => (current?.id === editorId ? null : current))
  }

  return (
    <AdminLayout>
      <section className={`${adminCard} px-5 py-6 sm:px-8 sm:py-8`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl">
              {t('admin.reviews.list_title')}
            </h1>
            <p className="mt-1.5 text-sm text-text-secondary sm:text-base">
              {t('admin.reviews.list_subtitle')}
            </p>
          </div>
          {hasFilters && (
            <button type="button" className={adminSecondaryButton} onClick={resetFilters}>
              {t('admin.reviews.reset_filters')}
            </button>
          )}
        </div>

        <div className="mt-5 space-y-3">
          <div className="relative">
            <FiSearch
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchDraft}
              maxLength={MAX_SEARCH_LENGTH}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={t('admin.reviews.search_placeholder')}
              aria-label={t('admin.reviews.search_label')}
              className={`${adminControl} pl-10`}
            />
          </div>

          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Select
              value={status}
              onChange={(next) => setFilter({ status: next })}
              options={[
                { value: 'all', label: t('admin.reviews.all_statuses') },
                { value: 'published', label: t('admin.reviews.published') },
                { value: 'unpublished', label: t('admin.reviews.hidden') },
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_statuses')}
            />
            <Select
              value={source}
              onChange={(next) => setFilter({ source: next })}
              options={[
                { value: 'all', label: t('admin.reviews.all_sources') },
                { value: 'user', label: t('admin.reviews.source_user') },
                { value: 'admin', label: t('admin.reviews.source_admin') },
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_sources')}
            />
            <Select
              value={minRating}
              onChange={(next) => setFilter({ min_rating: next })}
              options={[
                { value: '', label: t('admin.reviews.all_ratings') },
                ...RATINGS.slice(1).map((value) => ({ value, label: `${value} ★` })),
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_ratings')}
            />
            <Select
              value={reply}
              onChange={(next) => setFilter({ has_reply: next === 'all' ? undefined : next })}
              options={[
                { value: 'all', label: t('admin.reviews.all_replies') },
                { value: 'false', label: t('admin.reviews.without_reply') },
                { value: 'true', label: t('admin.reviews.with_reply') },
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_replies')}
            />
            <Select
              value={sort}
              onChange={(next) => setFilter({ sort: next })}
              options={REVIEW_SORTS.map((value) => ({
                value,
                label: t(`admin.reviews.sort_${value}`, { defaultValue: value }),
              }))}
              className={adminSelect}
              aria-label={t('admin.reviews.sort_displayed_desc')}
            />
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm text-text-secondary">
              {t('admin.reviews.date_from')}
              <input
                type="date"
                value={dateFrom}
                onChange={(event) => setFilter({ date_from: event.target.value || undefined })}
                className={adminControl}
                aria-label={t('admin.reviews.date_from')}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-text-secondary">
              {t('admin.reviews.date_to')}
              <input
                type="date"
                value={dateTo}
                onChange={(event) => setFilter({ date_to: event.target.value || undefined })}
                className={adminControl}
                aria-label={t('admin.reviews.date_to')}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-text-secondary">
              {t('admin.reviews.max_rating', { defaultValue: t('admin.reviews.all_ratings') })}
              <Select
                value={maxRating}
                onChange={(next) => setFilter({ max_rating: next })}
                options={[
                  { value: '', label: t('admin.reviews.all_ratings') },
                  ...RATINGS.slice(1).map((value) => ({ value, label: `${value} ★` })),
                ]}
                className={adminSelect}
                aria-label={t('admin.reviews.max_rating', { defaultValue: t('admin.reviews.all_ratings') })}
              />
            </label>
          </div>

          {productId > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-text-secondary">
              <span data-testid="admin-reviews-product-filter">
                {t('admin.reviews.product_filter', { id: productId })}
              </span>
              <Link
                to={`/admin/products/${productId}/edit?tab=reviews`}
                className={adminSecondaryButton}
              >
                {t('admin.reviews.open_product')}
              </Link>
              <button
                type="button"
                className={adminSecondaryButton}
                onClick={() => setFilter({ product_id: undefined })}
              >
                {t('admin.reviews.reset_filters')}
              </button>
            </div>
          )}
        </div>

        {focusedReviewId > 0 && !focused.isLoading && !focusedReview && (
          <p className="mt-4 text-sm text-danger" role="status">
            {t('admin.reviews.focused_missing')}
          </p>
        )}

        {editor && (
          <ReviewEditor
            key={editor.id}
            productId={editor.mode === 'edit' ? editor.productId : productId}
            review={editor.mode === 'edit' ? editor.review : null}
            onClose={() => closeEditor(editor.id)}
            onSaved={() => void reviews.refetch()}
            onDeleted={() => void reviews.refetch()}
          />
        )}

        <div className="mt-5">
          {reviews.isError ? (
            <AdminError
              message={adminErrorText(reviews.error)}
              onRetry={() => void reviews.refetch()}
              compact
            />
          ) : reviews.isLoading ? (
            <AdminTableSkeleton
              columns={[
                { widthClass: 'w-[34%]', contentClass: 'h-4 w-40' },
                { widthClass: 'w-[22%]', contentClass: 'h-4 w-24' },
                { widthClass: 'w-[20%]', contentClass: 'h-4 w-20' },
                { contentClass: 'h-10 w-28' },
              ]}
              rows={6}
            />
          ) : total === 0 ? (
            <AdminEmpty
              title={t('admin.reviews.empty_title')}
              description={hasFilters ? t('admin.common.empty_desc') : t('admin.reviews.empty_desc')}
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse">
                  <thead>
                    <tr className={adminTableHead}>
                      <th scope="col" className={`${adminTableHeadCell} w-[34%]`}>
                        {t('admin.reviews.col_client')}
                      </th>
                      <th scope="col" className={`${adminTableHeadCell} w-[22%]`}>
                        {t('admin.reviews.col_rating')}
                      </th>
                      <th scope="col" className={`${adminTableHeadCell} w-[20%]`}>
                        {t('admin.reviews.col_status')}
                      </th>
                      <th scope="col" className={adminTableHeadCell}>
                        {t('admin.reviews.col_actions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviews.data?.items.map((review) => (
                      <tr key={review.id} className="border-b border-border last:border-0">
                        <td className={`${adminTableCell} text-sm text-text-primary`}>
                          {review.reviewer_name}
                        </td>
                        <td className={adminTableCell}>
                          <StarsDisplay value={review.rating} />
                        </td>
                        <td className={adminTableCell}>
                          <span
                            className={`text-sm ${review.is_published ? 'text-success' : 'text-text-muted'}`}
                          >
                            {review.is_published
                              ? t('admin.reviews.published')
                              : t('admin.reviews.hidden')}
                          </span>
                        </td>
                        <td className={adminTableCell}>
                          <button
                            type="button"
                            onClick={() => openEditor(review)}
                            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-medium text-text-primary transition-colors hover:border-border-hover hover:bg-surface-3"
                          >
                            <FiEdit2 className="h-4 w-4" aria-hidden="true" />
                            {t('admin.reviews.edit')}
                          </button>
                        </td>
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
                  onPageChange={(next) =>
                    setSearchParams((current) => withParams(current, { page: next }))
                  }
                  onPageSizeChange={(size) => setFilter({ page_size: size })}
                />
              </div>
            </>
          )}
        </div>
      </section>
    </AdminLayout>
  )
}
