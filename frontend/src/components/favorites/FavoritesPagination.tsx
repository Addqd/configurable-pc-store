import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

interface Props {
  currentPage: number
  totalPages: number
  /** Ordered page numbers with '…' gaps, produced by the shared pure helper. */
  pages: (number | '…')[]
  /** URL of one page, so a page link is a real navigation entry. */
  hrefForPage: (page: number) => string
  /** Adjacent-page buttons share the same URL state as the links. */
  onNavigate: (page: number) => void
}

/**
 * Pagination of the favorites grid.
 *
 * Independent copy of the approved catalog pagination: same centred nav, same 36 px
 * buttons, same active state, same ellipsis and the same previous/next semantics,
 * so paging favorites feels identical to paging the catalog.
 */
export function FavoritesPagination({ currentPage, totalPages, pages, hrefForPage, onNavigate }: Props) {
  const { t } = useTranslation()
  if (totalPages <= 1) return null
  return <nav className="flex items-center justify-center gap-1 py-6" aria-label={t('catalog.pagination')} data-testid="favorites-pagination">
    <button type="button" onClick={() => onNavigate(currentPage - 1)} disabled={currentPage === 1} aria-label={t('catalog.prev_page')} className="flex h-9 w-9 items-center justify-center rounded-md text-text-primary hover:bg-surface-3 disabled:opacity-40">‹</button>
    {pages.map((page, index) => page === '…'
      ? <span key={`dots-${index}`} className="flex h-9 w-9 items-center justify-center text-text-muted">…</span>
      : <Link
        key={page}
        to={hrefForPage(page)}
        aria-label={t('catalog.page', { page })}
        aria-current={page === currentPage ? 'page' : undefined}
        onClick={() => window.scrollTo({ top: 0, behavior: 'instant' })}
        className={`flex h-9 w-9 items-center justify-center rounded-md text-sm font-medium ${page === currentPage ? 'bg-primary text-white dark:text-[#08090C]' : 'text-text-primary hover:bg-surface-3'}`}
      >{page}</Link>)}
    <button type="button" onClick={() => onNavigate(currentPage + 1)} disabled={currentPage === totalPages} aria-label={t('catalog.next_page')} className="flex h-9 w-9 items-center justify-center rounded-md text-text-primary hover:bg-surface-3 disabled:opacity-40">›</button>
  </nav>
}
