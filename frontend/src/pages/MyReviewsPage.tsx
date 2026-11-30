import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
// Local Fontsource files only: this page owns its display typography and never
// changes the storefront's global font stack.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import { ErrorPage } from '../components/error/ErrorPage'
import { MyReviewCard } from '../components/reviews/MyReviewCard'
import { MyReviewsPagination } from '../components/reviews/MyReviewsPagination'
import { MyReviewsSkeleton } from '../components/reviews/MyReviewsSkeleton'
import { primaryQueryErrorStatus } from '../api/errorStatus'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { useGetMyReviewsApiV1ProfileReviewsGet, getGetMyReviewsApiV1ProfileReviewsGetQueryKey } from '../api/generated/client'
import '../components/reviews/myReviews.css'

/** The only page sizes this list offers, identical to the approved admin pager. */
const PAGE_SIZE_OPTIONS = [10, 20, 50] as const
const DEFAULT_PAGE_SIZE = 10

/** A page number from the URL; anything that is not a positive integer means page 1. */
function readPage(searchParams: URLSearchParams): number {
  const raw = Number(searchParams.get('page') ?? 1)
  return Number.isSafeInteger(raw) && raw > 0 ? raw : 1
}

/** A page size from the URL; only 10, 20 and 50 are meaningful. */
function readPageSize(searchParams: URLSearchParams): number {
  const raw = Number(searchParams.get('page_size'))
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(raw) ? raw : DEFAULT_PAGE_SIZE
}

/**
 * The server state of the own-reviews route.
 *
 * Called once by the route owner so a fullscreen error can replace the whole route
 * before any storefront chrome exists. The request never runs for a guest: the
 * endpoint is private and a visitor has nothing to list.
 *
 * The active account id is part of the query key, so a session change addresses a
 * different cache entry and can never render another account's list. The first key
 * segment stays the endpoint URL, which is what classifies the query as private.
 */
function useMyReviews(enabled: boolean, accountId: string | null) {
  const [searchParams] = useSearchParams()
  const requestedPageSize = readPageSize(searchParams)
  const requestedPage = readPage(searchParams)
  const query = useGetMyReviewsApiV1ProfileReviewsGet(
    { page: requestedPage, page_size: requestedPageSize },
    {
      query: {
        enabled,
        retry: false,
        queryKey: [...getGetMyReviewsApiV1ProfileReviewsGetQueryKey({ page: requestedPage, page_size: requestedPageSize }), accountId] as const,
        // Keep the current page on screen while the next page of the same account is
        // in flight, so the list never collapses to a skeleton between two pages.
        // Another account's response is never reused as a placeholder: the guard
        // compares the previous query's own account segment.
        placeholderData: (previousData, previousQuery) =>
          previousQuery?.queryKey.at(-1) === accountId ? previousData : undefined,
      },
    },
  )
  // The response that is actually on screen owns the numbers — including while it is
  // placeholder data of the previous query. The rendered slice cannot be described
  // with the metadata of a request that has not answered yet: reviews 21–30 of a
  // page-3/ten-per-page response must never be labelled "Показано 1–41 из 41" only
  // because fifty per page was requested in the meantime.
  const displayedPage = query.data?.page ?? requestedPage
  const displayedPageSize = query.data?.page_size ?? requestedPageSize
  const displayedTotal = query.data?.total ?? 0
  const displayedTotalPages = Math.max(1, query.data?.total_pages ?? 1)
  const currentPage = Math.min(displayedPage, displayedTotalPages)
  // Only an answer to the requested query is the truth: placeholder metadata still
  // carries the previous page size.
  const authoritative = query.data !== undefined && !query.isPlaceholderData
  return {
    query,
    requestedPage,
    requestedPageSize,
    currentPage,
    pageSize: displayedPageSize,
    total: displayedTotal,
    totalPages: displayedTotalPages,
    // An out-of-range page is repaired in the URL instead of showing an empty list,
    // but only once the data for the requested page has actually arrived.
    outOfRange: authoritative && requestedPage > displayedTotalPages,
    errorStatus: primaryQueryErrorStatus(query),
  }
}

type MyReviewsState = ReturnType<typeof useMyReviews>

/**
 * `/account/reviews` — every review of the signed-in account in one place.
 *
 * Read-only overview: the product page owns creating, editing and deleting a review,
 * so this page has no mutation controls at all. The route owns the query, so a
 * 403/404/429/500/503 renders the existing fullscreen error page instead of the
 * Header, the title and the list.
 */
export function MyReviewsPage() {
  const { t } = useTranslation()
  const accountId = useAccountStore((state) => state.activeAccountId)
  // The session lives in an HTTP-only refresh cookie, so the first paint cannot know
  // whether a visitor is signed in. Until that answer arrives the page shows a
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

  const state = useMyReviews(accountId !== null, accountId)
  if (state.errorStatus) return <ErrorPage status={state.errorStatus} />

  const waitingForSession = session === 'checking' && accountId === null
  const sessionUnavailable = session === 'unavailable' && accountId === null

  return (
    <StorefrontLayout mainClassName="flex flex-col pt-[64px]">
        <div className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col px-4 pb-10">
          <div className="pt-4"><BackButton /></div>
          <header className="pb-1 pt-3">
            <h1 className="pc-my-reviews-title">{t('my_reviews.title')}</h1>
            <p className="pc-my-reviews-subtitle mt-1.5 text-sm">{t('my_reviews.subtitle')}</p>
          </header>
          {waitingForSession
            ? <div className="pt-3"><MyReviewsSkeleton /></div>
            : sessionUnavailable
              ? <GuestFrame><SessionRetry onRetry={() => { setSession('checking'); check() }} /></GuestFrame>
              : accountId === null
                ? <GuestFrame><LoginPrompt /></GuestFrame>
                // A different account must never inherit another account's page,
                // page size or revealed text.
                : <MyReviewsContent key={accountId} state={state} />}
        </div>
    </StorefrontLayout>
  )
}

/** Centred card shell of the two guest states: page chrome, no private data. */
function GuestFrame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto mt-6 h-fit w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-[0_5px_24px_var(--color-shadow)]">
      {children}
    </div>
  )
}

/** Existing login-required pattern: no private data, one action. */
function LoginPrompt() {
  const { t } = useTranslation()
  const openAuthModal = useUIStore((state) => state.openAuthModal)
  return (
    <>
      <h2 className="mb-2 text-2xl font-bold text-text-primary">{t('my_reviews.login_title')}</h2>
      <p className="mb-6 text-text-muted">{t('my_reviews.login_desc')}</p>
      <button
        type="button"
        onClick={() => openAuthModal('login')}
        className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]"
      >{t('account.login_btn')}</button>
    </>
  )
}

/** The session check itself failed: retry, never a silent empty list. */
function SessionRetry({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <>
      <p role="alert" className="mb-6 text-text-muted">{t('common.load_error')}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]"
      >{t('common.retry')}</button>
    </>
  )
}

function MyReviewsContent({ state }: { state: MyReviewsState }) {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { query, requestedPageSize, currentPage, pageSize, total, totalPages, outOfRange } = state
  const items = query.data?.items ?? []
  // While another page or page size is in flight, the visible list is still the
  // previous response: its own numbers are displayed, and the controls that would
  // ask for yet another page stay disabled until the authoritative answer arrives.
  // A finished but failed request leaves them enabled, so a failed page-size change
  // can be retried instead of leaving the pager locked.
  const pendingDisplay = query.isPlaceholderData && query.isFetching

  // The URL is the single source of page state, so an out-of-range page is repaired
  // in place instead of leaving an empty list under a valid-looking URL. Placeholder
  // metadata belongs to the previous page size, so it must never rewrite the URL of
  // the page that was actually requested — for example the page restored by Back.
  useEffect(() => {
    if (!query.data || query.isPlaceholderData) return
    const desired = currentPage === 1 ? null : String(currentPage)
    if (searchParams.get('page') === desired) return
    const next = new URLSearchParams(searchParams)
    if (desired === null) next.delete('page')
    else next.set('page', desired)
    setSearchParams(next, { replace: true })
  }, [currentPage, query.data, query.isPlaceholderData, searchParams, setSearchParams])

  const changePage = (page: number) => {
    if (pendingDisplay || page === currentPage || page < 1 || page > totalPages) return
    const next = new URLSearchParams(searchParams)
    next.set('page', String(page))
    next.set('page_size', String(pageSize))
    setSearchParams(next) // push: Back/Forward restores the previous page
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  const changePageSize = (size: number) => {
    if (pendingDisplay || size === requestedPageSize) return
    const next = new URLSearchParams(searchParams)
    next.set('page_size', String(size))
    // A different page size starts a new sequence: page 1 of the new size.
    next.delete('page')
    setSearchParams(next)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  // A failure without any usable data is a local error; a failed background refetch
  // keeps the reviews that are already on screen.
  const localError = query.isError && query.data === undefined

  return (
    <div className="flex flex-1 flex-col pt-2">
      {localError ? (
        <div role="alert" className="py-16 text-center text-text-muted">
          <p>{t('common.load_error')}</p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="mt-3 rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-text-primary hover:border-border-hover"
          >{t('common.retry')}</button>
        </div>
      ) : query.isPending || outOfRange ? (
        <MyReviewsSkeleton />
      ) : total === 0 ? (
        // Zero reviews is an invitation, not a "nothing found" message.
        <div className="py-16 text-center" role="status">
          <h2 className="pc-my-reviews-empty-title mb-3">{t('my_reviews.empty_title')}</h2>
          <p className="mx-auto max-w-xl text-sm text-text-muted">{t('my_reviews.empty_desc')}</p>
          <Link
            to="/catalog"
            className="pc-my-reviews-body mt-6 inline-block text-sm font-medium text-primary hover:underline"
          >{t('my_reviews.empty_cta')}</Link>
        </div>
      ) : (
        <>
          <div
            className="pc-my-reviews-list space-y-2"
            data-testid="my-reviews-list"
            aria-busy={query.isPlaceholderData}
          >
            {items.map((review) => <MyReviewCard key={review.id} review={review} />)}
          </div>
          {/* The pager belongs to the bottom of the main area: when the list is
              shorter than the desktop viewport the free space opens between the
              last card and the pager, then the Footer follows immediately. With a
              long list there is no free space and the pager simply follows the
              last card. */}
          {/* The pager belongs to the bottom of the main area: when the list is
              shorter than the desktop viewport the free space opens between the
              last card and the pager, then the Footer follows immediately. With a
              long list there is no free space and the pager simply follows the
              last card. Its controls describe the list that is rendered, so they
              must not start another request on top of a pending one. */}
          <div className="mt-auto pt-10">
            <MyReviewsPagination
              page={currentPage}
              pageSize={pageSize}
              total={total}
              totalPages={totalPages}
              onPageChange={changePage}
              onPageSizeChange={changePageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              disabled={pendingDisplay}
            />
          </div>
        </>
      )}
    </div>
  )
}
