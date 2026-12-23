import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FiEdit2, FiPlus, FiSearch } from 'react-icons/fi'
import { useListReviewsApiV1AdminReviewsGet } from '../../api/generated/client'
import type { AdminReviewOut } from '../../api/generated/model'
import { adminErrorText, MAX_SEARCH_LENGTH, type AdminReviewSort } from '../../admin/params'
import { useDebouncedValue } from '../../utils/useDebouncedValue'
import { AdminEmpty, AdminError } from './AdminFeedback'
import { AdminTableSkeleton } from '../skeletons/AdminSkeletons'
import { AdminPagination } from './AdminPagination'
import { ReviewEditor } from './ReviewEditor'
import { StarsDisplay } from './Stars'
import { adminControl, adminPrimaryButton, adminSelect, adminTableHead, adminTableHeadCell, adminTableCell } from './adminStyles'
import { Select } from '../ui/select'

const STATUSES = ['all', 'published', 'unpublished'] as const
const RATINGS = ['', '5', '4', '3', '2', '1'] as const
const SORTS: readonly AdminReviewSort[] = ['displayed_desc', 'displayed_asc', 'rating_desc', 'created_desc', 'created_asc']

type EditorState =
  | { id: string; mode: 'create' }
  | { id: string; mode: 'edit'; review: AdminReviewOut }
  | null

let editorSequence = 0
const nextEditorId = () => `review-editor-${++editorSequence}`

export function ProductReviewsPanel({
  productId,
  focusReviewId,
}: {
  productId: number
  /** A concrete review that must be revealed even when it is not on page one. */
  focusReviewId?: number
}) {
  const { t } = useTranslation()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('all')
  const [rating, setRating] = useState('')
  const [sort, setSort] = useState<AdminReviewSort>('displayed_desc')
  const [search, setSearch] = useState('')
  const query = useDebouncedValue(search, 300)
  const [editor, setEditor] = useState<EditorState>(null)

  const reviews = useListReviewsApiV1AdminReviewsGet({
    product_id: productId,
    page,
    page_size: pageSize,
    q: query || undefined,
    status,
    min_rating: rating ? Number(rating) : undefined,
    max_rating: rating ? Number(rating) : undefined,
    sort,
  })

  const total = reviews.data?.total ?? 0
  const totalPages = reviews.data?.total_pages ?? 1

  // Addressed read so a linked review outside the first page is still revealed.
  const focused = useListReviewsApiV1AdminReviewsGet(
    { review_id: focusReviewId, product_id: productId, page: 1, page_size: 1 },
    { query: { enabled: Boolean(focusReviewId), retry: false } },
  )
  const focusedReview = focused.data?.items?.[0] ?? null


  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value)
    setPage(1)
  }

  const openEditor = (next: { mode: 'create' } | { mode: 'edit'; review: AdminReviewOut }) => {
    setEditor({ ...next, id: nextEditorId() })
  }

  // A linked review is revealed by the addressed read, independent of the page.
  useEffect(() => {
    if (!focusReviewId || !focusedReview) return
    setEditor((current) => {
      if (current?.mode === 'edit' && current.review.id === focusedReview.id) return current
      return { id: nextEditorId(), mode: 'edit', review: focusedReview }
    })
  }, [focusReviewId, focusedReview])

  /**
   * Completion handlers are bound to the editor that started the request: a slow
   * mutation for review A must not close the editor that was opened for review B.
   */
  const closeEditor = (editorId: string) => {
    setEditor((current) => (current?.id === editorId ? null : current))
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-text-primary">{t('admin.reviews.title')}</h2>
        <button
          type="button"
          onClick={() => openEditor({ mode: 'create' })}
          className={adminPrimaryButton}
        >
          <FiPlus className="h-4 w-4" aria-hidden="true" />
          {t('admin.reviews.add')}
        </button>
      </div>

      <div className="mt-4 space-y-3">
        <div className="relative">
          <FiSearch className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
          <input
            type="search"
            value={search}
            maxLength={MAX_SEARCH_LENGTH}
            onChange={(event) => { setSearch(event.target.value); setPage(1) }}
            placeholder={t('admin.reviews.search_placeholder')}
            aria-label={t('admin.reviews.search_label')}
            className={`${adminControl} pl-10`}
          />
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="relative">
            <span className="sr-only">{t('admin.reviews.all_ratings')}</span>
            <Select
              value={rating}
              onChange={(next) => resetPage(setRating)(next)}
              options={[
                { value: '', label: t('admin.reviews.all_ratings') },
                ...RATINGS.slice(1).map((value) => ({ value, label: `${value} ★` })),
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_ratings')}
            />
          </label>
          <label className="relative">
            <span className="sr-only">{t('admin.reviews.all_statuses')}</span>
            <Select
              value={status}
              onChange={(next) => resetPage(setStatus)(
                STATUSES.includes(next as (typeof STATUSES)[number])
                  ? (next as (typeof STATUSES)[number])
                  : 'all',
              )}
              options={[
                { value: 'all', label: t('admin.reviews.all_statuses') },
                { value: 'published', label: t('admin.reviews.published') },
                { value: 'unpublished', label: t('admin.reviews.hidden') },
              ]}
              className={adminSelect}
              aria-label={t('admin.reviews.all_statuses')}
            />
          </label>
          <label className="relative">
            <span className="sr-only">{t('admin.reviews.sort_displayed_desc')}</span>
            <Select
              value={sort}
              onChange={(next) => resetPage(setSort)(next as AdminReviewSort)}
              options={SORTS.map((value) => ({ value, label: t(`admin.reviews.sort_${value}`) }))}
              className={adminSelect}
              aria-label={t('admin.reviews.sort_displayed_desc')}
            />
          </label>
        </div>
      </div>

      {editor && (
        <ReviewEditor
          key={editor.id}
          productId={productId}
          review={editor.mode === 'edit' ? editor.review : null}
          onClose={() => closeEditor(editor.id)}
          onSaved={() => setPage(1)}
          onDeleted={() => setPage(1)}
        />
      )}

      <div className="mt-5">
        {reviews.isError ? (
          <AdminError message={adminErrorText(reviews.error)} onRetry={() => void reviews.refetch()} compact />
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
            description={query || rating || status !== 'all' ? t('admin.common.empty_desc') : t('admin.reviews.empty_desc')}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead>
                  <tr className={adminTableHead}>
                    <th scope="col" className={`${adminTableHeadCell} w-[34%]`}>{t('admin.reviews.col_client')}</th>
                    <th scope="col" className={`${adminTableHeadCell} w-[22%]`}>{t('admin.reviews.col_rating')}</th>
                    <th scope="col" className={`${adminTableHeadCell} w-[20%]`}>{t('admin.reviews.col_status')}</th>
                    <th scope="col" className={adminTableHeadCell}>{t('admin.reviews.col_actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {reviews.data?.items.map((review) => (
                    <tr key={review.id} className="border-b border-border last:border-0">
                      <td className={`${adminTableCell} text-sm text-text-primary`}>{review.reviewer_name}</td>
                      <td className={adminTableCell}><StarsDisplay value={review.rating} /></td>
                      <td className={adminTableCell}>
                        <span className={`text-sm ${review.is_published ? 'text-success' : 'text-text-muted'}`}>
                          {review.is_published ? t('admin.reviews.published') : t('admin.reviews.hidden')}
                        </span>
                      </td>
                      <td className={adminTableCell}>
                        <button
                          type="button"
                          onClick={() => openEditor({ mode: 'edit', review })}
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
                onPageChange={setPage}
                onPageSizeChange={(size) => { setPageSize(size); setPage(1) }}
              />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
