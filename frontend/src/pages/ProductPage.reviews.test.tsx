import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { render, createTestQueryClient } from '../test-utils'
import { mockCatalogFetch } from '../test-api'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { ProductPage } from './ProductPage'

vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))

const PRODUCT_SLUG = 'cpu-ryzen-5-7600'
const PRODUCT_ID = 13

interface ReviewRow {
  id: number
  reviewer_name: string
  rating: number
  displayed_at: string
}

/** Reviews as the API returns them, newest first unless a test reorders them. */
const reviewRows = (count: number): ReviewRow[] => Array.from({ length: count }, (_, index) => ({
  id: 500 + index,
  reviewer_name: `Клиент ${index + 1}`,
  rating: 5 - (index % 3),
  // Newest first, one day apart.
  displayed_at: `2026-10-${String(count - index).padStart(2, '0')}T10:00:00Z`,
}))
const apiReview = (row: ReviewRow) => ({
  ...row, product_id: PRODUCT_ID, user_id: 100 + row.id, source: 'user',
  author_name: null, body: `Текст отзыва ${row.id}`, is_published: true, store_reply: null,
  created_at: row.displayed_at, updated_at: row.displayed_at,
})

interface ReviewsServer {
  rows: ReviewRow[]
  /** Return a failing response for these 1-based page numbers. */
  failingPages?: number[]
  /** Never resolve these 1-based pages, so the request stays pending. */
  holdPages?: number[]
  requests: URLSearchParams[]
}

function stubReviews(server: ReviewsServer) {
  const catalogFetch = vi.mocked(fetch)
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    const parsed = new URL(String(url), 'http://localhost')
    if (/\/reviews$/.test(parsed.pathname)) {
      server.requests.push(parsed.searchParams)
      const page = Number(parsed.searchParams.get('page') ?? '1')
      const pageSize = Number(parsed.searchParams.get('page_size') ?? '20')
      const sort = parsed.searchParams.get('sort') ?? 'newest'
      if (server.failingPages?.includes(page)) {
        return new Response(JSON.stringify({ detail: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
      if (server.holdPages?.includes(page)) return new Promise<Response>(() => {})
      const ordered = [...server.rows]
      if (sort === 'newest') ordered.sort((a, b) => b.displayed_at.localeCompare(a.displayed_at) || b.id - a.id)
      if (sort === 'oldest') ordered.sort((a, b) => a.displayed_at.localeCompare(b.displayed_at) || a.id - b.id)
      if (sort === 'rating') ordered.sort((a, b) => b.rating - a.rating || b.displayed_at.localeCompare(a.displayed_at) || b.id - a.id)
      const totalPages = Math.max(1, Math.ceil(ordered.length / pageSize))
      return new Response(JSON.stringify({
        items: ordered.slice((page - 1) * pageSize, page * pageSize).map(apiReview),
        total: ordered.length, page, page_size: pageSize, total_pages: totalPages,
        average_rating: ordered.length ? ordered.reduce((sum, row) => sum + row.rating, 0) / ordered.length : 0,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return catalogFetch(url, init)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const setup = () => render(
  <MemoryRouter initialEntries={[`/products/${PRODUCT_SLUG}`]}>
    <Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes>
  </MemoryRouter>,
)

/** The reviews section, scoped by the write-review control it owns. */
function reviewsSection() {
  const section = screen.getByRole('button', { name: 'Оставить отзыв' }).closest('section')
  if (!section) throw new Error('reviews section missing')
  return within(section)
}
const revealedNames = (): string[] => reviewsSection().getAllByRole('article')
  .map(article => article.querySelector('p.font-semibold')?.textContent ?? '')
const showMoreButton = () => screen.queryByRole('button', { name: /Смотреть ещё/ })

beforeEach(() => {
  mockCatalogFetch()
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useUIStore.setState({ authModalOpen: false })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('server-paginated product reviews', () => {
  it('requests only the first page of five reviews and hides the control when they are all', async () => {
    const server: ReviewsServer = { rows: reviewRows(4), requests: [] }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(4))
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].get('page')).toBe('1')
    expect(server.requests[0].get('page_size')).toBe('5')
    expect(server.requests[0].get('sort')).toBe('newest')
    expect(showMoreButton()).toBeNull()
  })

  it('shows five of a longer list and reveals up to ten more per click', async () => {
    const server: ReviewsServer = { rows: reviewRows(12), requests: [] }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    expect(showMoreButton()).toBeTruthy()
    // Nothing beyond the first page was downloaded up front.
    expect(server.requests.every(params => params.get('page') === '1')).toBe(true)

    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(12))
    // One click fetched the two remaining pages (5 + 5) as a single batch.
    expect(server.requests.map(params => params.get('page'))).toEqual(['1', '2', '3'])
    await waitFor(() => expect(showMoreButton()).toBeNull())
    expect(revealedNames()).toEqual(reviewRows(12).map(row => row.reviewer_name))
  })

  it('reveals the last incomplete batch and then removes the fade and the button', async () => {
    const requests: URLSearchParams[] = []
    stubReviews({ rows: reviewRows(17), requests })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(15))
    expect(showMoreButton()).toBeTruthy()

    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(17))
    await waitFor(() => expect(showMoreButton()).toBeNull())
    expect(requests.map(params => params.get('page'))).toEqual(['1', '2', '3', '4'])
  })

  it('shows the server total and average rating, not just the first page', async () => {
    stubReviews({ rows: reviewRows(12), requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    expect(reviewsSection().getByText('12 отзывов')).toBeTruthy()
    // Rows cycle 5,4,3; the average covers every published review.
    expect(reviewsSection().getByText('4.0')).toBeTruthy()
  })

  it('starts over at five reviews when the sorting mode changes', async () => {
    const requests: URLSearchParams[] = []
    stubReviews({ rows: reviewRows(12), requests })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(12))

    fireEvent.change(screen.getByLabelText('Сортировка отзывов'), { target: { value: 'oldest' } })

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    // The oldest-first page is a different cache entry, not a re-sort of the old one.
    const last = requests.at(-1)!
    expect(last.get('sort')).toBe('oldest')
    expect(last.get('page')).toBe('1')
    expect(revealedNames()[0]).toBe('Клиент 12')
    expect(showMoreButton()).toBeTruthy()
  })

  it('keeps the revealed reviews when the next batch fails and retries without duplicates', async () => {
    const requests: URLSearchParams[] = []
    stubReviews({ rows: reviewRows(12), requests, failingPages: [2] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)

    const retry = await screen.findByRole('button', { name: 'Повторить' })
    // Nothing was lost and nothing was duplicated by the failed batch.
    expect(revealedNames()).toHaveLength(5)

    stubReviews({ rows: reviewRows(12), requests })
    fireEvent.click(retry)

    await waitFor(() => expect(revealedNames()).toHaveLength(12))
    expect(new Set(revealedNames()).size).toBe(12)
    await waitFor(() => expect(showMoreButton()).toBeNull())
  })

  it('does not reveal a batch while its request is pending', async () => {
    const requests: URLSearchParams[] = []
    stubReviews({ rows: reviewRows(12), requests, holdPages: [2] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect((showMoreButton() as HTMLButtonElement).disabled).toBe(true))
    expect(revealedNames()).toHaveLength(5)
    expect(requests.map(params => params.get('page'))).toEqual(['1', '2'])
  })

  it('keeps a cached page visible while the same reviews refetch in the background', async () => {
    const client = createTestQueryClient()
    stubReviews({ rows: reviewRows(6), requests: [] })
    render(
      <MemoryRouter initialEntries={[`/products/${PRODUCT_SLUG}`]}>
        <Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes>
      </MemoryRouter>,
      { client },
    )

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    await act(async () => { void client.refetchQueries({ queryKey: ['product-reviews', PRODUCT_ID] }) })

    expect(revealedNames()).toHaveLength(5)
    expect(showMoreButton()).toBeTruthy()
  })
})
