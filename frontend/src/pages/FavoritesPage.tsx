import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { FiFilter } from 'react-icons/fi'
// Local Fontsource files only: this page owns its display typography and never
// changes the storefront's global font stack.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import { ErrorPage } from '../components/error/ErrorPage'
import { FavoriteProductCard } from '../components/favorites/FavoriteProductCard'
import { FavoritesFilterDrawer } from '../components/favorites/FavoritesFilterDrawer'
import { FavoritesGridSkeleton } from '../components/favorites/FavoritesGridSkeleton'
import { FavoritesPagination } from '../components/favorites/FavoritesPagination'
import { readFilters, writeFilters, getPageNumbers, type FilterState } from '../data/catalogModel'
import { resolveCatalogQuery, productFromSummary } from '../api/catalogAdapter'
import { primaryQueryErrorStatus } from '../api/errorStatus'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import {
  useGetFavoriteFilterOptionsApiV1FavoritesFiltersGet,
  useGetFavoriteProductsApiV1FavoritesProductsGet,
} from '../api/generated/client'
import '../components/favorites/favorites.css'

/** The favorites URL of one page, keeping the applied filters and the search term. */
function favoritesHref(filters: FilterState, query: string, page: number): string {
  const params = writeFilters(filters, query, page).toString()
  return params ? `/account/favorites?${params}` : '/account/favorites'
}

/**
 * `/account/favorites` — the private favorites catalog.
 *
 * Structurally it is the approved catalog page (back button, filter toolbar,
 * marketplace grid, pagination) with the favorites heading above it, but every
 * visual piece is a favorites-specific component and the data comes from the
 * private `/api/v1/favorites/products` endpoint, so a catalog change can never
 * accidentally alter this page or expose another account's data.
 *
 * The route owns the favorites query, so a fullscreen error (403/404/429/500/503) can
 * replace the entire route: the existing error page renders without Header, Footer or
 * any favorites element around it, exactly like `OrdersPage` and `SavesPage`.
 */
export function FavoritesPage() {
  const { t } = useTranslation()
  const accountId = useAccountStore((state) => state.activeAccountId)
  // The session lives in an HTTP-only refresh cookie, so the first paint cannot
  // know whether a visitor is signed in. Until that answer arrives the page shows a
  // placeholder instead of flashing the login panel at a signed-in user.
  const [session, setSession] = useState<'checking' | 'ready' | 'unavailable'>(
    () => (accountId ? 'ready' : 'checking'),
  )
  const check = useCallback(() => {
    if (useAccountStore.getState().activeAccountId) return () => {}
    let active = true
    void useAccountStore.getState().restore().then((outcome) => {
      if (active) setSession(outcome === 'unavailable' ? 'unavailable' : 'ready')
    })
    return () => { active = false }
  }, [])
  useEffect(() => check(), [check])
  if (accountId !== null && session !== 'ready') setSession('ready')
  // The data layer belongs to the route owner: a fullscreen error has to replace the
  // whole route, not sit inside the Header and the Footer. Requests stay disabled
  // until an account is known, so a guest never touches a private endpoint.
  const catalog = useFavoritesCatalog(accountId !== null)
  // 403/404/429/500/503 render the existing error page as the entire route content:
  // no Header, Footer, back button, title, toolbar, grid or pagination survives it.
  if (catalog.errorStatus) return <ErrorPage status={catalog.errorStatus} />
  const waitingForSession = session === 'checking' && accountId === null
  const sessionUnavailable = session === 'unavailable' && accountId === null
  return <StorefrontLayout>
    {waitingForSession
      ? <div className="pt-[64px]">
        {/* The page title is known before the session answer arrives, so it is
            rendered immediately: no vertical shift when the grid appears. */}
        <div className="mx-auto max-w-[1320px] px-4 pt-4"><BackButton /></div>
        <div className="mx-auto max-w-[1320px] px-4 pb-1 pt-3"><h1 className="pc-favorites-title">{t('favorites.title')}</h1></div>
        <div className="mx-auto max-w-[1320px] px-4 py-5"><FavoritesGridSkeleton /></div>
      </div>
      : sessionUnavailable
        ? <GuestRetry onRetry={() => { setSession('checking'); check() }} />
        : accountId === null
          ? <GuestPanel />
          // A different account must never inherit another account's open drawer,
          // page or selection state.
          : <FavoritesContent key={accountId} catalog={catalog} />}
  </StorefrontLayout>
}

/** Centred card shell of the two guest states: back button, no private data. */
function GuestCard({ children }: { children: ReactNode }) {
  return <div className="bg-surface-2 px-4 pt-24">
    <div className="mx-auto w-full max-w-[1320px]">
      <BackButton className="mb-5" />
      <div className="mx-auto h-fit w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-[0_5px_24px_var(--color-shadow)]">{children}</div>
    </div>
  </div>
}

/** Existing login-required pattern: no private data, one action. */
function GuestPanel() {
  const { t } = useTranslation()
  const openAuthModal = useUIStore((state) => state.openAuthModal)
  return <GuestCard>
    <h1 className="mb-2 text-2xl font-bold text-text-primary">{t('favorites.login_title')}</h1>
    <p className="mb-6 text-text-muted">{t('favorites.login_desc')}</p>
    <button type="button" onClick={() => openAuthModal('login')}
      className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('account.login_btn')}</button>
  </GuestCard>
}

/** The session check itself failed: retry, never a silent empty favorites page. */
function GuestRetry({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return <GuestCard>
    <p role="alert" className="mb-6 text-text-muted">{t('common.load_error')}</p>
    <button type="button" onClick={onRetry}
      className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('common.retry')}</button>
  </GuestCard>
}

/**
 * The server state of the signed-in favorites route.
 *
 * It is called once by the route owner so the page can decide about the fullscreen
 * error before any of the storefront shell exists. The product request never waits
 * for filter metadata: the favorites grid must load even when `/favorites/filters`
 * is unavailable, and selections that cannot be turned into API slugs yet are left
 * out of the request and reported instead.
 */
function useFavoritesCatalog(enabled: boolean) {
  const [searchParams] = useSearchParams()
  const applied = useMemo(() => readFilters(searchParams), [searchParams])
  const query = searchParams.get('q') || ''
  const rawPage = Number(searchParams.get('page') || 1)
  const requestedPage = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const allOptions = useGetFavoriteFilterOptionsApiV1FavoritesFiltersGet(undefined, { query: { enabled, retry: false } })
  const { params, unresolved } = resolveCatalogQuery(applied, query, requestedPage, allOptions.data)
  const products = useGetFavoriteProductsApiV1FavoritesProductsGet(params, { query: { enabled, retry: false } })
  return { applied, query, unresolved, allOptions, products, errorStatus: primaryQueryErrorStatus(products) }
}

type FavoritesCatalog = ReturnType<typeof useFavoritesCatalog>

function FavoritesContent({ catalog }: { catalog: FavoritesCatalog }) {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { applied, query, unresolved, products, allOptions } = catalog
  const urlKey = searchParams.toString()
  // The draft belongs to one concrete favorites URL: a navigation (pagination,
  // Back/Forward, header link) always ends drawer editing and the checkboxes are
  // rehydrated from the new URL on the next open. This is React's documented
  // "adjust state when a prop changes" pattern, not an Effect + setState.
  const [editing, setEditing] = useState<FilterState | null>(null)
  const [draftUrlKey, setDraftUrlKey] = useState(urlKey)
  if (draftUrlKey !== urlKey) {
    setDraftUrlKey(urlKey)
    if (editing !== null) setEditing(null)
  }
  const filtersOpen = editing !== null
  const draft = editing ?? applied
  const openButtonRef = useRef<HTMLButtonElement>(null)
  const notApplied = [
    unresolved.categories.length ? t('catalog.filter.categories') : null,
    unresolved.types.length ? t('catalog.filter.types') : null,
    unresolved.manufacturers.length ? t('catalog.filter.manufacturers') : null,
  ].filter((label): label is string => label !== null)
  const rawPage = Number(searchParams.get('page') || 1)
  const requestedPage = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const draftParams = allOptions.data ? resolveCatalogQuery(draft, '', 1, allOptions.data).params : undefined
  const filteredOptions = useGetFavoriteFilterOptionsApiV1FavoritesFiltersGet(draftParams && {
    categories: draftParams.categories, types: draftParams.types,
  }, { query: { enabled: filtersOpen && !!draftParams, retry: false } })
  const totalPages = products.data?.total_pages ?? 1
  const currentPage = Math.min(requestedPage, totalPages)
  // A page number the server does not have is not an empty favorites page: the
  // repaired URL below requests the canonical page, so this state is loading, not
  // «nothing found».
  const pageOutOfRange = products.data !== undefined && requestedPage > currentPage
  const pageProducts = products.data?.items.map(productFromSummary) ?? []
  const pagination = getPageNumbers(currentPage, totalPages)
  // Dependent metadata narrows types, colors and manufacturers; it must never shrink
  // the category pool to the current selection, or the user could not add a second
  // favourite category to the same draft.
  const filterOptions = filteredOptions.data && allOptions.data
    ? { ...filteredOptions.data, categories: allOptions.data.categories }
    : filteredOptions.data ?? allOptions.data
  const optionsLoading = filterOptions === undefined && (
    allOptions.isPending || (filtersOpen && !!draftParams && filteredOptions.isPending)
  )
  const optionsFailed = filterOptions === undefined && (allOptions.isError || filteredOptions.isError)
  const retryOptions = () => {
    void allOptions.refetch()
    if (filtersOpen && draftParams) void filteredOptions.refetch()
  }
  // Only real filters and the search term count: sorting is not filtering, so a
  // favorites collection that is simply empty keeps the approved empty state.
  const filtersActive = applied.categories.length > 0 || applied.types.length > 0 ||
    applied.colors.length > 0 || applied.manufacturers.length > 0 || applied.saleOnly ||
    query.trim().length > 0
  // Zero favorites with nothing filtered out is not a filtered empty result: the
  // approved empty state replaces the toolbar, the grid and the pagination.
  const noFavorites = products.data !== undefined && products.data.total === 0 && !filtersActive

  // The URL is the single source of page state, so an out-of-range page is repaired
  // in place instead of showing an empty favorites page.
  useEffect(() => {
    const raw = searchParams.get('page')
    if (products.data && raw && raw !== String(currentPage)) {
      const fixed = new URLSearchParams(searchParams)
      if (currentPage === 1) fixed.delete('page'); else fixed.set('page', String(currentPage))
      setSearchParams(fixed, { replace: true })
    }
  }, [currentPage, searchParams, setSearchParams, products.data])

  const open = () => { setEditing(readFilters(searchParams)) }
  const close = useCallback(() => { setEditing(null); openButtonRef.current?.focus() }, [])
  const changeDraft = (filters: FilterState) => setEditing(filters)
  const apply = () => {
    const next = draft
    setEditing(null)
    setSearchParams(writeFilters(next, query, 1)) // push: Back/Forward restores prior state
    openButtonRef.current?.focus()
  }
  const changePage = (page: number) => {
    if (page === currentPage || page < 1 || page > totalPages) return
    setSearchParams(writeFilters(applied, query, page))
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  return <div className="w-full pt-[64px]">
    <div className="mx-auto max-w-[1320px] px-4 pt-4"><BackButton /></div>
    <div className="mx-auto max-w-[1320px] px-4 pb-1 pt-3">
      <h1 className="pc-favorites-title">{t('favorites.title')}</h1>
    </div>
    {!noFavorites && <div className="mx-auto flex max-w-[1320px] items-center justify-between px-4 py-5">
      <button ref={openButtonRef} type="button" onClick={open} aria-haspopup="dialog" aria-expanded={filtersOpen} className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-medium text-text-primary hover:border-border-hover hover:bg-surface-3"><FiFilter className="h-4 w-4" aria-hidden="true" />{t('catalog.filters')}</button>
      {products.data && <span className="text-sm text-text-muted">{t('catalog.found', { count: products.data.total, count_label: t('common.product_labels', { count: products.data.total }) })}</span>}
    </div>}
    <div className="mx-auto max-w-[1320px] px-4 pb-6">
      {allOptions.isError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-text-muted"><span>{notApplied.length ? t('catalog.filter.partial_error', { filters: notApplied.join(', ') }) : t('catalog.filter.load_error')}</span><button type="button" onClick={() => void allOptions.refetch()} className="rounded-md border border-border bg-surface-3 px-3 py-1 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button></div>}
      {/* Only a failure without usable data is a local error: a failed background
          refetch keeps the retained page rendered. */}
      {products.isError && products.data === undefined
        ? <div role="alert" className="py-20 text-center text-text-muted"><p>{t('common.load_error')}</p><button type="button" onClick={() => void products.refetch()} className="mt-3 rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button></div>
        : products.isLoading || pageOutOfRange
          ? <FavoritesGridSkeleton />
          : noFavorites
            // No favorites at all: an invitation, not a "nothing found" message.
            ? <div className="py-20 text-center" role="status">
              <h2 className="pc-favorites-empty-title mb-3">{t('favorites.empty_title')}</h2>
              <p className="pc-favorites-empty-text mx-auto max-w-xl text-sm text-text-muted">{t('favorites.empty_desc')}</p>
              <Link to="/catalog" className="pc-favorites-empty-text mt-6 inline-block text-sm font-medium text-primary hover:underline">{t('favorites.empty_cta')}</Link>
            </div>
            : pageProducts.length
              ? <>
                <div className="flex flex-wrap justify-center gap-3" data-testid="favorites-grid">
                  {pageProducts.map(p => <div key={p.id} className="min-w-0 w-[calc((100%-0.75rem)/2)] sm:w-[calc((100%-1.5rem)/3)] md:w-[calc((100%-2.25rem)/4)] lg:w-[calc((100%-3rem)/5)] xl:w-[calc((100%-3.75rem)/6)]"><FavoriteProductCard product={p} /></div>)}
                </div>
                <FavoritesPagination currentPage={currentPage} totalPages={totalPages} pages={pagination}
                  hrefForPage={(page) => favoritesHref(applied, query, page)} onNavigate={changePage} />
              </>
              : <div className="py-20 text-center" role="status">
                <h2 className="mb-2 text-lg font-medium text-text-primary">{t('catalog.no_results')}</h2>
                <p className="text-sm text-text-muted">{t('catalog.no_results_desc')}</p>
                {filtersActive && <button type="button" onClick={() => setSearchParams(new URLSearchParams())} className="mt-4 rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-text-primary hover:border-border-hover">{t('catalog.filter.reset')}</button>}
              </div>}
    </div>
    <FavoritesFilterDrawer open={filtersOpen} filters={draft} onFiltersChange={changeDraft} onApply={apply} onClose={close}
      options={filterOptions} optionsLoading={optionsLoading} optionsError={optionsFailed} onRetryOptions={retryOptions} />
  </div>
}
