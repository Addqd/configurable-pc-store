import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { render, createTestQueryClient } from '../test-utils'
import { mockCatalogFetch } from '../test-api'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { ProductPage } from './ProductPage'
import { notifications } from '../lib/notifications'

/** Message keys of the notifications this page produced. */
const notificationKeys = () => notifications.getVisible().map((item) => item.messageKey)

vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))

const PRODUCT_SLUG = 'cpu-ryzen-5-7600'
const PRODUCT_ID = 13

interface ReviewRow {
  id: number
  reviewer_name: string
  rating: number
  /** `null` models a review the API has no public date for. */
  displayed_at: string | null
  /** Stored creation time, reported by the API separately from `displayed_at`. */
  created_at?: string
  /** The public API's reply field; absent means the store has not answered. */
  store_reply?: string | null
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
  author_name: null, body: `Текст отзыва ${row.id}`, is_published: true, store_reply: row.store_reply ?? null,
  created_at: row.created_at ?? row.displayed_at, updated_at: row.displayed_at,
})

interface ReviewsServer {
  rows: ReviewRow[]
  /** Return a failing response for these 1-based page numbers. */
  failingPages?: number[]
  /** Never resolve these 1-based pages, so the request stays pending. */
  holdPages?: number[]
  /** Never resolve selected pages; the test releases them through `resolved`. */
  hold?: (page: number, sort: string) => boolean
  /** Release a held request, keyed by `page:sort`. */
  resolved?: Record<string, () => void>
  requests: URLSearchParams[]
}

function stubReviews(server: ReviewsServer) {
  const catalogFetch = vi.mocked(fetch)
  const responseFor = (page: number, pageSize: number, sort: string) => {
    const ordered = [...server.rows]
    const at = (row: ReviewRow) => row.displayed_at ?? ''
    if (sort === 'newest') ordered.sort((a, b) => at(b).localeCompare(at(a)) || b.id - a.id)
    if (sort === 'oldest') ordered.sort((a, b) => at(a).localeCompare(at(b)) || a.id - b.id)
    if (sort === 'rating') ordered.sort((a, b) => b.rating - a.rating || at(b).localeCompare(at(a)) || b.id - a.id)
    const totalPages = Math.max(1, Math.ceil(ordered.length / pageSize))
    return new Response(JSON.stringify({
      items: ordered.slice((page - 1) * pageSize, page * pageSize).map(apiReview),
      total: ordered.length, page, page_size: pageSize, total_pages: totalPages,
      average_rating: ordered.length ? ordered.reduce((sum, row) => sum + row.rating, 0) / ordered.length : 0,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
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
      if (server.hold?.(page, sort)) {
        return new Promise<Response>(resolve => {
          server.resolved = { ...server.resolved, [`${page}:${sort}`]: () => resolve(responseFor(page, pageSize, sort)) }
        })
      }
      return responseFor(page, pageSize, sort)
    }
    return catalogFetch(url, init)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

/** Releases a request held by `hold` and waits for the UI to settle. */
const release = async (server: ReviewsServer, key: string) => {
  const resolve = server.resolved?.[key]
  if (!resolve) throw new Error(`no held request for ${key}`)
  delete server.resolved?.[key]
  await act(async () => { resolve() })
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); notifications.reset() })

describe('public store replies', () => {
  it('renders the reply the public review API returns, under its own review', async () => {
    const rows = reviewRows(2)
    rows[0].store_reply = 'Спасибо за отзыв! Рады, что всё подошло.'
    stubReviews({ rows, requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(2))
    const articles = reviewsSection().getAllByRole('article')

    // `store_reply` from the API is the reply that is shown, and only on its review.
    expect(articles[0].textContent).toContain('Ответ магазина')
    expect(articles[0].textContent).toContain('Спасибо за отзыв! Рады, что всё подошло.')
    expect(articles[1].textContent).not.toContain('Ответ магазина')
  })

  it('renders no reply block for a null or whitespace-only API reply', async () => {
    const rows = reviewRows(2)
    rows[0].store_reply = null
    rows[1].store_reply = '   '
    stubReviews({ rows, requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(2))
    expect(reviewsSection().queryByText('Ответ магазина')).toBeNull()
    expect(reviewsSection().getAllByRole('article').every(article => article.querySelector('.border-l-2') === null)).toBe(true)
  })
})

describe('public review dates', () => {
  it('shows displayed_at in Moscow time instead of the stored created_at', async () => {
    const rows = reviewRows(1)
    rows[0].displayed_at = '2026-10-12T10:00:00Z'
    // The stored creation time is deliberately different: the API's public date wins.
    rows[0].created_at = '2025-03-04T06:00:00Z'
    stubReviews({ rows, requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(1))
    const article = reviewsSection().getAllByRole('article')[0]
    // 10:00 UTC is 13:00 in Moscow; seconds and the ISO form never appear.
    expect(article.textContent).toContain('12.10.2026, 13:00')
    expect(article.textContent).not.toContain('2025-03-04')
    expect(article.textContent).not.toContain('04.03.2025')
    expect(article.textContent).not.toContain('10:00:00')
  })

  it('falls back to created_at only when displayed_at is absent', async () => {
    const row = reviewRows(1)[0]
    stubReviews({ rows: [{ ...row, displayed_at: null, created_at: '2026-05-06T07:00:00Z', reviewer_name: 'Клиент без даты' }], requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toEqual(['Клиент без даты']))
    // 07:00 UTC is 10:00 in Moscow.
    expect(reviewsSection().getAllByRole('article')[0].textContent).toContain('06.05.2026, 10:00')
  })
})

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

  it('starts at five reviews again when a previously expanded mode is selected again', async () => {
    stubReviews({ rows: reviewRows(27), requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(15))

    fireEvent.change(screen.getByLabelText('Сортировка отзывов'), { target: { value: 'oldest' } })
    await waitFor(() => expect(revealedNames()[0]).toBe('Клиент 27'))

    fireEvent.change(screen.getByLabelText('Сортировка отзывов'), { target: { value: 'newest' } })

    // The 15 revealed before must not come back: a mode always starts at one page.
    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    expect(revealedNames()).toEqual(['Клиент 1', 'Клиент 2', 'Клиент 3', 'Клиент 4', 'Клиент 5'])
    expect(showMoreButton()).toBeTruthy()
  })

  it('grows 5 → 15 → 25 and then reveals the final incomplete batch', async () => {
    const requests: URLSearchParams[] = []
    stubReviews({ rows: reviewRows(27), requests })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(15))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(25))
    // Exactly ten more per click, never a repeated review.
    expect(new Set(revealedNames()).size).toBe(25)
    expect(showMoreButton()).toBeTruthy()

    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(27))
    await waitFor(() => expect(showMoreButton()).toBeNull())
    expect(requests.map(params => params.get('page'))).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('survives rapid sorting changes without mixing the orders', async () => {
    stubReviews({ rows: reviewRows(27), requests: [] })
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect(revealedNames()).toHaveLength(15))

    const select = screen.getByLabelText('Сортировка отзывов')
    fireEvent.change(select, { target: { value: 'oldest' } })
    fireEvent.change(select, { target: { value: 'rating' } })
    fireEvent.change(select, { target: { value: 'newest' } })

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    expect(revealedNames()).toEqual(['Клиент 1', 'Клиент 2', 'Клиент 3', 'Клиент 4', 'Клиент 5'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not let a pending expansion of one mode block the newly selected mode', async () => {
    const server: ReviewsServer = {
      rows: reviewRows(27), requests: [],
      hold: (page, sort) => page === 2 && sort === 'newest',
    }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect((showMoreButton() as HTMLButtonElement).disabled).toBe(true))

    fireEvent.change(screen.getByLabelText('Сортировка отзывов'), { target: { value: 'oldest' } })
    await waitFor(() => expect(revealedNames()[0]).toBe('Клиент 27'))

    // The abandoned newest request keeps its own pending state; it must not
    // latch the oldest list shut.
    const button = showMoreButton() as HTMLButtonElement
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(revealedNames()).toHaveLength(15))
  })

  it('keeps the active mode pending when an abandoned request finishes later', async () => {
    const server: ReviewsServer = { rows: reviewRows(27), requests: [], hold: page => page === 2 }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect((showMoreButton() as HTMLButtonElement).disabled).toBe(true))

    fireEvent.change(screen.getByLabelText('Сортировка отзывов'), { target: { value: 'oldest' } })
    await waitFor(() => expect((showMoreButton() as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(showMoreButton()!)
    await waitFor(() => expect((showMoreButton() as HTMLButtonElement).disabled).toBe(true))

    // The newest page finally answers while the oldest batch is still in flight.
    await release(server, '2:newest')

    expect(revealedNames()).toHaveLength(5)
    expect((showMoreButton() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()

    await release(server, '2:oldest')
    await waitFor(() => expect(revealedNames()).toHaveLength(15))
    expect(revealedNames()[0]).toBe('Клиент 27')
  })

  it('retries an expansion whose second page failed and finishes the batch', async () => {
    const server: ReviewsServer = { rows: reviewRows(27), requests: [], failingPages: [3] }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)

    const retry = await screen.findByRole('button', { name: 'Повторить' })
    expect(revealedNames()).toHaveLength(5)

    delete server.failingPages
    fireEvent.click(retry)

    await waitFor(() => expect(revealedNames()).toHaveLength(15))
    expect(new Set(revealedNames()).size).toBe(15)
  })

  it('never duplicates reviews when the control is clicked repeatedly', async () => {
    const server: ReviewsServer = { rows: reviewRows(27), requests: [], hold: page => page === 2 }
    stubReviews(server)
    setup()

    await waitFor(() => expect(revealedNames()).toHaveLength(5))
    fireEvent.click(showMoreButton()!)
    fireEvent.click(showMoreButton()!)
    fireEvent.click(showMoreButton()!)

    // Three clicks while the batch is in flight still ask for one next page.
    expect(server.requests.filter(params => params.get('page') === '2')).toHaveLength(1)
    await release(server, '2:newest')

    await waitFor(() => expect(revealedNames()).toHaveLength(15))
    expect(new Set(revealedNames()).size).toBe(15)
    expect(revealedNames()).toEqual(Array.from({ length: 15 }, (_, index) => `Клиент ${index + 1}`))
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

  it('keeps a cached page visible while the same reviews refetch in the background', async () => {    const client = createTestQueryClient()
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

describe('own review writes', () => {
  const signIn = () => useAccountStore.setState({
    accounts: { '42': { account: { id: '42', email: 'me@example.test', username: 'me', displayName: 'me', avatar: '', createdAt: 0 } } },
    activeAccountId: '42',
  })

  /**
   * Answers the own-review read and the review write endpoints.
   *
   * `ownAfterWrite` lets a test prove the refetch actually happened: the first GET
   * answers `own`, every later GET answers `ownAfterWrite`. Without that, a stale
   * manual key would look identical to a refreshed one.
   */
  const stubOwnReview = (options: { own: Record<string, unknown> | null; ownAfterWrite?: Record<string, unknown> | null }) => {
    const catalogFetch = vi.mocked(fetch)
    const url = new URL(`http://localhost/api/v1/products/${PRODUCT_ID}/reviews/my`).pathname
    const reviewUrl = new URL(`http://localhost/api/v1/products/${PRODUCT_ID}/reviews`).pathname
    const favoriteUrl = new URL(`http://localhost/api/v1/favorites/${PRODUCT_ID}/is-favorited`).pathname
    let written = false
    const ownReads: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      if (path === url) {
        ownReads.push(method)
        const own = written && options.ownAfterWrite !== undefined ? options.ownAfterWrite : options.own
        return new Response(JSON.stringify(own), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (path === favoriteUrl) return new Response(JSON.stringify({ is_favorited: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path === reviewUrl && (method === 'POST' || method === 'PATCH')) {
        written = true
        return new Response(JSON.stringify({
          id: 900, product_id: PRODUCT_ID, user_id: 42, source: 'user', author_name: null,
          reviewer_name: 'me', rating: 5, body: 'Отзыв', is_published: false,
          store_reply: null, displayed_at: '2026-11-01T10:00:00Z', created_at: '2026-11-01T10:00:00Z',
        }), { status: method === 'POST' ? 201 : 200, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(input, init)
    }))
    return { ownReads }
  }

  const submitOwnReview = async () => {
    const button = screen.getByRole('button', { name: 'Оставить отзыв' }) as HTMLButtonElement
    // The control stays disabled until the own-review query answered.
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    const text = dialog.querySelector('#review-text') as HTMLTextAreaElement
    fireEvent.change(text, { target: { value: 'Отзыв' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить' }))
  }

  it('reports a submitted review once, without claiming publication', async () => {
    signIn()
    stubOwnReview({ own: null })
    setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeTruthy())

    await submitOwnReview()
    await waitFor(() => expect(notificationKeys()).toContain('notifications.review.created'))
    // Only the submission is confirmed; moderation may still be pending.
    expect(notificationKeys()).not.toContain('notifications.review.updated')
  })

  it('reports an edited review as an update', async () => {
    signIn()
    stubOwnReview({ own: {
      id: 900, product_id: PRODUCT_ID, user_id: 42, source: 'user', author_name: null,
      reviewer_name: 'me', rating: 4, body: 'Старый текст', is_published: true,
      store_reply: null, displayed_at: '2026-11-01T10:00:00Z', created_at: '2026-11-01T10:00:00Z',
    } })
    setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Изменить отзыв' })).toBeTruthy())

    const editButton = screen.getByRole('button', { name: 'Изменить отзыв' }) as HTMLButtonElement
    await waitFor(() => expect(editButton.disabled).toBe(false))
    fireEvent.click(editButton)
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(dialog.querySelector('#review-text') as HTMLTextAreaElement, { target: { value: 'Новый текст' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить' }))

    await waitFor(() => expect(notificationKeys()).toContain('notifications.review.updated'))
    expect(notificationKeys()).not.toContain('notifications.review.created')
  })

  it('#20 refetches the manual own-review query and switches the form to edit mode', async () => {
    signIn()
    // The own review does not exist before the write and does exist afterwards: the
    // only way the UI can switch controls is a real refetch of ['my-review', id].
    const { ownReads } = stubOwnReview({
      own: null,
      ownAfterWrite: {
        id: 900, product_id: PRODUCT_ID, user_id: 42, source: 'user', author_name: null,
        reviewer_name: 'me', rating: 5, body: 'Отзыв', is_published: false,
        store_reply: null, displayed_at: '2026-11-01T10:00:00Z', created_at: '2026-11-01T10:00:00Z',
      },
    })
    setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeTruthy())
    expect(ownReads).toHaveLength(1)

    await submitOwnReview()

    // The manual key was invalidated, so the page re-read the own review…
    await waitFor(() => expect(ownReads.length).toBeGreaterThan(1))
    // …and the create control turned into the edit control.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Изменить отзыв' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Оставить отзыв' })).toBeNull()
  })

  it('#20 does not invalidate a review query after a failed submission', async () => {
    signIn()
    const { ownReads } = stubOwnReview({ own: null })
    const catalogFetch = vi.mocked(fetch)
    // Reject the write itself, keeping the own-review read intact.
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      if (path.endsWith('/reviews') && method === 'POST') {
        return new Response(JSON.stringify({ detail: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(input, init)
    }))
    setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeTruthy())
    const readsBefore = ownReads.length

    await submitOwnReview()

    await waitFor(() => expect(notificationKeys()).toContain('notifications.review.create_failed'))
    // A failure must not pretend the own review changed.
    expect(ownReads.length).toBe(readsBefore)
    expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeTruthy()
  })
})
