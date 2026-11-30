import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router'
import { render } from '../test-utils'
import { MyReviewsPage } from './MyReviewsPage'
import App from '../App'
import { clearPrivateQueryCache, isPrivateQueryKey, queryClient } from '../api/queryClient'
import { getGetMyReviewsApiV1ProfileReviewsGetQueryKey } from '../api/generated/client'
import { QueryClient } from '@tanstack/react-query'
import { useAccountStore } from '../stores/accountStore'
import { useCartStore } from '../stores/cartStore'
import { useUIStore } from '../stores/uiStore'
// The declared baseline is the only part of the collapsed card geometry that a JSDOM
// test can honestly check; rendered heights are measured in a real browser.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Vitest serves `?raw` CSS as an empty module, so the stylesheet is read from disk.
// The documented test command runs from `frontend/`.
const myReviewsCss = readFileSync(
  resolve(process.cwd(), 'src/components/reviews/myReviews.css'),
  'utf8',
)

vi.mock('../components/Header', () => ({ Header: () => <div data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div data-testid="footer" /> }))

const account = {
  id: '7',
  username: 'qa',
  email: 'qa@example.com',
  displayName: 'QA',
  avatar: '',
  createdAt: 0,
}

/** One item of the private own-reviews endpoint. */
const review = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  product_id: 100 + id,
  rating: 5,
  body: 'Отличная видеокарта! Температуры в играх держит на очень хорошем уровне, работает тихо даже под нагрузкой.',
  created_at: '2025-02-12T09:00:00+00:00',
  store_reply: 'Благодарим за подробный отзыв! Очень рады, что видеокарта оправдала ваши ожидания.',
  product: {
    id: 100 + id,
    slug: `product-${id}`,
    name: `Товар ${id}`,
    category: 'Видеокарты',
    price: '66990.00',
    cover_image_url: `/media/cover-${id}.webp`,
  },
  ...overrides,
})

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

interface MockOptions {
  total?: number
  items?: number
  fail?: boolean
  status?: number
  reviews?: unknown[]
}

function mockReviewsFetch({ total = 4, items, fail = false, status = 500, reviews }: MockOptions = {}) {
  let failing = fail
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/v1/profile/reviews') {
      if (failing) return json({ detail: 'boom' }, status)
      const page = Number(url.searchParams.get('page') || 1)
      const pageSize = Number(url.searchParams.get('page_size') || 10)
      const pageTotal = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize))
      const count = items ?? pageTotal
      return json({
        items: reviews ?? Array.from({ length: count }, (_, index) => review((page - 1) * pageSize + index + 1)),
        total,
        page,
        page_size: pageSize,
        total_pages: Math.max(1, Math.ceil(total / pageSize)),
      })
    }
    return json({ detail: 'Not found' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, recover: () => { failing = false } }
}

const reviewCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter(url => url.includes('/api/v1/profile/reviews'))

const lastReviewCall = (fetchMock: ReturnType<typeof vi.fn>) => {
  const calls = reviewCalls(fetchMock)
  return new URL(calls[calls.length - 1], 'http://localhost')
}

function renderPage(path = '/account/reviews', client?: Parameters<typeof render>[1]) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/account/reviews" element={<MyReviewsPage />} />
        <Route path="/catalog" element={<div data-testid="catalog-page" />} />
        <Route path="/" element={<div data-testid="home-page" />} />
      </Routes>
    </MemoryRouter>,
    client,
  )
}

beforeEach(() => {
  useAccountStore.setState({ activeAccountId: null, accounts: {} })
  useCartStore.setState({ activeAccountId: null, items: [], orders: [], favorites: [], nextOrderId: 1 })
  useUIStore.setState({ authModalOpen: false, profileOpen: false })
  document.cookie = 'csrf_token=; Max-Age=0; path=/'
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  queryClient.clear()
})

const signIn = () => useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account } } })

describe('my reviews page — route and structure', () => {
  it('is registered at /account/reviews and renders its title for a guest', async () => {
    mockReviewsFetch()
    window.history.pushState({}, '', '/account/reviews')
    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: 'Мои отзывы' })).toBeTruthy()
    expect(screen.getByText('Все ваши отзывы о приобретённых товарах в одном месте')).toBeTruthy()
  })

  it('renders the title in Tektur and the subtitle and body text in Inter', async () => {
    signIn()
    mockReviewsFetch()
    renderPage()

    const heading = await screen.findByRole('heading', { level: 1, name: 'Мои отзывы' })
    expect(heading.className).toContain('pc-my-reviews-title')
    const subtitle = screen.getByText('Все ваши отзывы о приобретённых товарах в одном месте')
    expect(subtitle.className).toContain('pc-my-reviews-subtitle')
    const card = (await screen.findAllByTestId('my-review-card'))[0]
    // Every ordinary string of the card is interface text.
    expect(within(card).getByText(/Отличная видеокарта/).className).toContain('pc-my-reviews-body')
  })

  it('keeps the existing back button, which returns through history', async () => {
    signIn()
    mockReviewsFetch()
    render(
      <MemoryRouter initialEntries={['/from', '/account/reviews']} initialIndex={1}>
        <Routes>
          <Route path="/from" element={<div data-testid="previous-page" />} />
          <Route path="/account/reviews" element={<MyReviewsPage />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
    expect(await screen.findByTestId('previous-page')).toBeTruthy()
  })

  it('renders four cards with an identical structure, real product data and store replies', async () => {
    signIn()
    mockReviewsFetch({ total: 4 })
    renderPage()

    const cards = await screen.findAllByTestId('my-review-card')
    expect(cards).toHaveLength(4)
    const classNames = new Set(cards.map(card => card.className))
    expect(classNames.size).toBe(1)

    const first = cards[0]
    expect(within(first).getByText('Видеокарты').className).toContain('text-text-muted')
    expect(within(first).getByText('Товар 1')).toBeTruthy()
    // The current price is formatted by the shared money formatter.
    expect(within(first).getByText(/66\s*990\s*₽/)).toBeTruthy()
    const image = within(first).getByRole('img', { name: 'Товар 1' }) as HTMLImageElement
    expect(image.getAttribute('src')).toBe('/media/cover-1.webp')
    expect(within(first).getByLabelText('5.0 / 5')).toBeTruthy()
    expect(within(first).getByText('12.02.2025')).toBeTruthy()

    for (const card of cards) {
      // Every card carries exactly one product image, one rating and one reply.
      expect(within(card).getAllByRole('img', { name: /Товар/ })).toHaveLength(1)
      expect(within(card).getAllByLabelText(/\d\.\d \/ 5/)).toHaveLength(1)
      expect(within(card).getAllByTestId('my-review-store-reply')).toHaveLength(1)
    }
  })

  it('links every card to the product detail page of its own slug', async () => {
    signIn()
    mockReviewsFetch({ total: 3 })
    renderPage()

    const cards = await screen.findAllByTestId('my-review-card')
    const hrefs = cards.map(card => within(card).getByRole('link', { name: 'К товару' }).getAttribute('href'))
    expect(hrefs).toEqual(['/products/product-1', '/products/product-2', '/products/product-3'])
  })

  it('shows the store reply without any extra reveal step and omits an empty one', async () => {
    signIn()
    mockReviewsFetch({
      total: 2,
      reviews: [
        review(1),
        review(2, { store_reply: '   ' }),
      ],
    })
    renderPage()

    const cards = await screen.findAllByTestId('my-review-card')
    expect(within(cards[0]).getByText('Ответ магазина')).toBeTruthy()
    // A whitespace-only reply is not a reply: no panel, no icon, no control.
    expect(within(cards[1]).queryByTestId('my-review-store-reply')).toBeNull()
    expect(within(cards[1]).queryByText('Ответ магазина')).toBeNull()
  })

  it('has no editing or deletion controls anywhere on the page', async () => {
    signIn()
    mockReviewsFetch({ total: 4 })
    renderPage()
    await screen.findAllByTestId('my-review-card')

    expect(screen.queryByRole('button', { name: /Редактировать|Изменить отзыв/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Удалить/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Оставить отзыв' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Сортировка отзывов' })).toBeNull()
  })

  it('uses one compact collapsed baseline for real and skeleton cards (heights are measured in a browser)', async () => {
    // jsdom has no layout engine, so this test says nothing about rendered heights. It
    // pins the two things it can prove: real and skeleton cards share one CSS baseline
    // of 160px (a floor, not a reservation for the tallest possible card), and no
    // component sets an inline or fixed height of its own.
    expect(myReviewsCss).toMatch(
      /\.pc-my-review-card,\s*\.pc-my-review-skeleton-card\s*\{[^}]*--pc-my-review-card-height:\s*160px;[^}]*min-height:\s*var\(--pc-my-review-card-height\);/s,
    )
    // The former "maximum collapsed card" reservation is gone for good.
    expect(myReviewsCss).not.toContain('307')

    signIn()
    const withReply = review(1)
    const withoutReply = review(2, { store_reply: null })
    mockReviewsFetch({ total: 2, reviews: [withReply, withoutReply] })
    const { unmount } = renderPage()

    const cards = await screen.findAllByTestId('my-review-card')
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card.className).toContain('pc-my-review-card')
      // Content-driven height: no inline style and no height utility on the card.
      expect(card.getAttribute('style')).toBeNull()
      expect(card.className).not.toContain('h-[')
    }
    expect(within(cards[0]).getByTestId('my-review-store-reply')).toBeTruthy()
    expect(within(cards[1]).queryByTestId('my-review-store-reply')).toBeNull()
    unmount()

    // The loading state uses the same baseline, so the list never jumps.
    signIn()
    mockReviewsFetch({ total: 2 })
    renderPage()
    const skeleton = await screen.findByTestId('my-reviews-skeleton')
    const skeletonCards = [...skeleton.children].filter((element) => element.tagName === 'DIV')
    expect(skeletonCards).toHaveLength(4)
    for (const card of skeletonCards) {
      expect(card.className).toContain('pc-my-review-skeleton-card')
      expect((card as HTMLElement).getAttribute('style')).toBeNull()
    }
  })

  it('paints the store reply on surface-3 and fades its text into that same panel', async () => {
    signIn()
    mockReviewsFetch({ total: 1 })
    renderPage()

    const card = (await screen.findAllByTestId('my-review-card'))[0]
    const panel = within(card).getByTestId('my-review-store-reply')
    expect(panel.className).toContain('bg-surface-3')
    // The scoped custom property is what the shared fade reads instead of the card
    // surface, and it lives on the panel only.
    expect(panel.className).toContain('pc-my-review-reply')
    const body = within(card).getByTestId('my-review-body')
    expect(body.firstElementChild?.className ?? '').not.toContain('pc-my-review-reply')
  })
})

describe('my reviews page — text expansion', () => {
  const longReview = 'Очень длинный текст отзыва, который занимает много строк и должен раскрываться отдельно. '.repeat(4)
  const longReply = 'Очень длинный ответ магазина, который тоже занимает много строк и раскрывается независимо. '.repeat(4)

  // jsdom has no layout, so the third-line decision is exercised against a
  // controlled paragraph height, the same way the ExpandableText tests do it.
  const LINE_HEIGHT = 20
  beforeEach(() => {
    // Keep the real computed style (accessible-name computation needs it) and only
    // pin the two typographic values the collapsed/expanded decision reads.
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element) => {
      const style = computed(element)
      Object.defineProperty(style, 'lineHeight', { configurable: true, value: `${LINE_HEIGHT}px` })
      Object.defineProperty(style, 'fontSize', { configurable: true, value: '14px' })
      return style
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.tagName === 'P' ? LINE_HEIGHT * 4 : 0
      return {
        x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height,
        width: 600, height, toJSON: () => ({}),
      } as DOMRect
    })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('expands the review and the store reply independently', async () => {
    signIn()
    mockReviewsFetch({
      total: 1,
      reviews: [review(1, { body: longReview, store_reply: longReply })],
    })
    renderPage()

    const card = (await screen.findAllByTestId('my-review-card'))[0]
    const body = within(card).getByTestId('my-review-body')
    const reply = within(card).getByTestId('my-review-store-reply')
    const reviewToggle = within(body).getByRole('button', { name: 'Развернуть' })
    const replyToggle = within(reply).getByRole('button', { name: 'Развернуть' })

    fireEvent.click(reviewToggle)
    await waitFor(() => expect(reviewToggle.textContent).toContain('Свернуть'))
    expect(replyToggle.textContent).toContain('Развернуть')

    fireEvent.click(replyToggle)
    await waitFor(() => expect(replyToggle.textContent).toContain('Свернуть'))
    expect(reviewToggle.textContent).toContain('Свернуть')

    // Collapsing the review leaves the reply expanded.
    fireEvent.click(reviewToggle)
    await waitFor(() => expect(reviewToggle.textContent).toContain('Развернуть'))
    expect(replyToggle.textContent).toContain('Свернуть')
  })
})

describe('my reviews page — pagination', () => {
  it('requests the first ten reviews by default', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 25 })
    renderPage()
    await screen.findAllByTestId('my-review-card')

    const call = lastReviewCall(fetchMock)
    expect(call.pathname).toBe('/api/v1/profile/reviews')
    expect(call.searchParams.get('page')).toBe('1')
    expect(call.searchParams.get('page_size')).toBe('10')
    expect(screen.getByText('Показано 1–10 из 25')).toBeTruthy()
  })

  it('offers exactly the 10/20/50 page sizes and resets to page 1 when changed', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 60 })
    renderPage('/account/reviews?page=3&page_size=10')
    await screen.findAllByTestId('my-review-card')

    const select = screen.getByLabelText('Показывать по') as HTMLSelectElement
    expect([...select.options].map(option => option.value)).toEqual(['10', '20', '50'])

    fireEvent.change(select, { target: { value: '50' } })
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page_size')).toBe('50'))
    const call = lastReviewCall(fetchMock)
    expect(call.searchParams.get('page')).toBe('1')
    expect(await screen.findByText('Показано 1–50 из 60')).toBeTruthy()
  })

  it('navigates pages and keeps the page in the URL', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 25 })
    renderPage()
    await screen.findAllByTestId('my-review-card')

    fireEvent.click(screen.getByRole('button', { name: 'Страница 2' }))
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('2'))
    expect(await screen.findByText('Показано 11–20 из 25')).toBeTruthy()
    expect(screen.getByRole('button', { current: 'page' }).textContent).toBe('2')

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }))
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('3'))
    expect(await screen.findByText('Показано 21–25 из 25')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('restores page and page size from browser history', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 60 })
    window.history.pushState({}, '', '/account/reviews')
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/account/reviews" element={<MyReviewsPage />} />
        </Routes>
      </BrowserRouter>,
    )
    await screen.findAllByTestId('my-review-card')

    fireEvent.change(screen.getByLabelText('Показывать по'), { target: { value: '20' } })
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page_size')).toBe('20'))
    // The controls stay disabled while the new response is pending, so the next
    // navigation only becomes possible with the authoritative page.
    expect(await screen.findByText('Показано 1–20 из 60')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Страница 2' }))
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('2'))

    window.history.back()
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('1'))
    expect(lastReviewCall(fetchMock).searchParams.get('page_size')).toBe('20')
    expect(await screen.findByText('Показано 1–20 из 60')).toBeTruthy()

    window.history.forward()
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('2'))
    expect(await screen.findByText('Показано 21–40 из 60')).toBeTruthy()
  })

  it('clamps an out-of-range page to the last page instead of showing an empty list', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 25 })
    renderPage('/account/reviews?page=99')
    await screen.findAllByTestId('my-review-card')

    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('3'))
    expect(screen.getByRole('button', { current: 'page' }).textContent).toBe('3')
    expect(screen.queryByText('Вы ещё не оставили ни одного отзыва')).toBeNull()
  })

  it('keeps the page restored by Back when the placeholder comes from another page size', async () => {
    signIn()
    // 41 reviews: five pages of ten, one page of fifty. Page 3 of ten is valid,
    // while the page-size-50 response reports a single page.
    const total = 41
    let gate: Promise<void> | null = null
    const gateControl: { open: (() => void) | null } = { open: null }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname !== '/api/v1/profile/reviews') return json({ detail: 'Not found' }, 404)
      const page = Number(url.searchParams.get('page') || 1)
      const pageSize = Number(url.searchParams.get('page_size') || 10)
      const count = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize))
      const body = {
        items: Array.from({ length: count }, (_, index) => review((page - 1) * pageSize + index + 1)),
        total,
        page,
        page_size: pageSize,
        total_pages: Math.max(1, Math.ceil(total / pageSize)),
      }
      if (gate) await gate
      return json(body)
    })
    vi.stubGlobal('fetch', fetchMock)

    // Page 3 at ten per page, restored from the URL.
    window.history.pushState({}, '', '/account/reviews?page=3&page_size=10')
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/account/reviews" element={<MyReviewsPage />} />
        </Routes>
      </BrowserRouter>,
      { client: queryClient },
    )
    expect(await screen.findByText('Показано 21–30 из 41')).toBeTruthy()

    // Fifty per page: a single page in total.
    fireEvent.change(screen.getByLabelText('Показывать по'), { target: { value: '50' } })
    expect(await screen.findByText('Показано 1–41 из 41')).toBeTruthy()

    // The restored page is no longer cached: Back has to fetch it again. The query key
    // carries the active account id, so the removal must address that exact entry —
    // removing only the generated prefix would leave the real entry in place.
    const restoredKey = [
      ...getGetMyReviewsApiV1ProfileReviewsGetQueryKey({ page: 3, page_size: 10 }),
      '7',
    ]
    queryClient.removeQueries({ queryKey: restoredKey, exact: true })
    expect(queryClient.getQueryData(restoredKey)).toBeUndefined()
    expect(queryClient.getQueryCache().find({ queryKey: restoredKey, exact: true })).toBeUndefined()
    gate = new Promise((resolve) => { gateControl.open = resolve })

    window.history.back()
    // The restored query is requested, and the older page-size response is only a
    // placeholder: it must not rewrite the URL of the page that was requested.
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('3'))
    expect(lastReviewCall(fetchMock).searchParams.get('page_size')).toBe('10')
    expect(window.location.search).toContain('page=3')
    expect(window.location.search).toContain('page_size=10')

    // The delayed answer is genuinely delayed: the list and the pager still describe
    // the response that is on screen (page 1 of 50), and the controls that would
    // request another page are disabled instead of contradicting it.
    expect(lastReviewCall(fetchMock).searchParams.get('page')).toBe('3')
    expect(screen.queryByText('Показано 21–30 из 41')).toBeNull()
    expect(screen.getAllByTestId('my-review-card')).toHaveLength(41)
    expect((screen.getByLabelText('Показывать по') as HTMLSelectElement).value).toBe('50')
    expect((screen.getByLabelText('Показывать по') as HTMLSelectElement).disabled).toBe(true)
    expect(screen.getByText('Показано 1–41 из 41')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Предыдущая страница' }) as HTMLButtonElement).disabled).toBe(true)

    gateControl.open?.()
    // The authoritative response updates the list, the counter and the controls
    // together, and page 3 really does exist.
    expect(await screen.findByText('Показано 21–30 из 41')).toBeTruthy()
    expect(screen.getAllByTestId('my-review-card')).toHaveLength(10)
    expect((screen.getByLabelText('Показывать по') as HTMLSelectElement).value).toBe('10')
    expect((screen.getByLabelText('Показывать по') as HTMLSelectElement).disabled).toBe(false)
    expect(window.location.search).toContain('page=3')
    expect(window.location.search).toContain('page_size=10')
    expect(screen.getByRole('button', { current: 'page' }).textContent).toBe('3')
  })
})

describe('my reviews page — states', () => {
  it('shows the reviews-specific skeleton while the list loads', async () => {
    signIn()
    mockReviewsFetch()
    renderPage()
    expect(await screen.findByTestId('my-reviews-skeleton')).toBeTruthy()
  })

  it('shows a login panel for a guest and never asks for private reviews', async () => {
    const { fetchMock } = mockReviewsFetch()
    renderPage()

    expect(await screen.findByRole('heading', { level: 2, name: 'Войдите, чтобы увидеть свои отзывы' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Войти' })).toBeTruthy()
    // The page title stays visible above the panel.
    expect(screen.getByRole('heading', { level: 1, name: 'Мои отзывы' })).toBeTruthy()
    expect(reviewCalls(fetchMock)).toHaveLength(0)
  })

  it('shows the approved empty state with a catalog link', async () => {
    signIn()
    mockReviewsFetch({ total: 0 })
    renderPage()

    expect(await screen.findByText('Вы ещё не оставили ни одного отзыва')).toBeTruthy()
    expect(screen.getByText('Отзывы о приобретённых товарах появятся здесь.')).toBeTruthy()
    const cta = screen.getByRole('link', { name: 'Перейти в каталог' })
    expect(cta.getAttribute('href')).toBe('/catalog')
    expect(screen.getByRole('heading', { level: 2, name: 'Вы ещё не оставили ни одного отзыва' }).className)
      .toContain('pc-my-reviews-empty-title')
    expect(screen.queryByTestId('my-review-card')).toBeNull()
    expect(screen.queryByTestId('my-reviews-pagination')).toBeNull()
    // Header, back button and title survive the empty state.
    expect(screen.getByTestId('header')).toBeTruthy()
    expect(screen.getByTestId('footer')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Назад' })).toBeTruthy()
  })

  it('reports a local failure with a retry and never as an empty list', async () => {
    signIn()
    const { fetchMock, recover } = mockReviewsFetch({ fail: true, status: 400 })
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить данные')
    expect(screen.queryByText('Вы ещё не оставили ни одного отзыва')).toBeNull()
    expect(screen.getByTestId('header')).toBeTruthy()

    recover()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findAllByTestId('my-review-card')
    expect(reviewCalls(fetchMock).length).toBeGreaterThan(1)
  })

  it.each([403, 404, 429, 500, 503])(
    'renders the existing fullscreen error page for %i without the storefront chrome',
    async (status) => {
      signIn()
      mockReviewsFetch({ fail: true, status })
      renderPage()

      expect(await screen.findByRole('heading', { level: 1, name: 'Приносим извинения' })).toBeTruthy()
      expect(screen.queryByTestId('header')).toBeNull()
      expect(screen.queryByTestId('footer')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Мои отзывы' })).toBeNull()
      expect(screen.queryByTestId('my-review-card')).toBeNull()
      expect(screen.queryByTestId('my-reviews-pagination')).toBeNull()
    },
  )
})

describe('my reviews page — session isolation', () => {
  it('classifies the private reviews path and clears it on a session change only', () => {
    expect(isPrivateQueryKey(['/api/v1/profile/reviews'])).toBe(true)
    queryClient.setQueryData(['/api/v1/profile/reviews', { page: 1 }], { items: ['user a'] })
    queryClient.setQueryData(['/api/v1/products', { page: 1 }], { items: ['public'] })

    clearPrivateQueryCache()

    expect(queryClient.getQueryData(['/api/v1/profile/reviews', { page: 1 }])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/products', { page: 1 }])).toEqual({ items: ['public'] })
  })

  it('refetches for the new account instead of showing the previous account\u2019s reviews', async () => {
    signIn()
    const { fetchMock } = mockReviewsFetch({ total: 1 })
    // The shared client is the one the application clears on a session change.
    renderPage('/account/reviews', { client: queryClient })
    await screen.findAllByTestId('my-review-card')
    const firstCount = reviewCalls(fetchMock).length

    // A session change drops the private cache, exactly like logout does.
    clearPrivateQueryCache()
    useAccountStore.setState({ activeAccountId: '8', accounts: { '8': { account: { ...account, id: '8' } } } })

    await waitFor(() => expect(reviewCalls(fetchMock).length).toBeGreaterThan(firstCount))
  })

  it('addresses its own cache entry per account, so a session change cannot reuse the old list', async () => {
    // Recognisable bodies, so a wrong entry is visible in the rendered list.
    const ownedReview = (id: number, owner: number) => review(id, {
      body: `Отзыв аккаунта ${owner}`,
      store_reply: null,
      product: {
        id: 900 + id,
        slug: `owned-${owner}-${id}`,
        name: `Товар аккаунта ${owner}`,
        category: 'Видеокарты',
        price: '66990.00',
        cover_image_url: `/media/owned-${owner}-${id}.webp`,
      },
    })
    let current = 7
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname !== '/api/v1/profile/reviews') return json({ detail: 'Not found' }, 404)
      return json({
        items: [ownedReview(current, current)],
        total: 1,
        page: 1,
        page_size: 10,
        total_pages: 1,
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    signIn()
    // A client with a long stale time: without an account segment in the query key,
    // the remounted page would render the previous account's cached list.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
    renderPage('/account/reviews', { client })
    expect(await screen.findByText('Отзыв аккаунта 7')).toBeTruthy()

    // The session changes without the private-cache cleanup path of `login`/`logout`.
    current = 8
    useAccountStore.setState({ activeAccountId: '8', accounts: { '8': { account: { ...account, id: '8' } } } })

    // Another account's list is a different cache entry, never a stale stand-in.
    expect(await screen.findByText('Отзыв аккаунта 8')).toBeTruthy()
    expect(screen.queryByText('Отзыв аккаунта 7')).toBeNull()
    // The private classification still works on the first key segment.
    const privateKeys = client.getQueryCache().getAll()
      .map((query) => query.queryKey)
      .filter((key) => isPrivateQueryKey(key))
    expect(privateKeys).toHaveLength(2)
    expect(privateKeys.every((key) => key[0] === '/api/v1/profile/reviews')).toBe(true)
    expect(privateKeys.map((key) => key.at(-1))).toEqual(['7', '8'])
  })

  it('never shows another account\u2019s reviews, even when the previous account answers late', async () => {
    // Distinct, recognisable data per account: the list has to switch completely.
    const ownedReview = (id: number, owner: number) => review(id, {
      body: `Отзыв аккаунта ${owner}`,
      product: {
        id: 900 + id,
        slug: `owned-${owner}-${id}`,
        name: `Товар аккаунта ${owner}`,
        category: 'Видеокарты',
        price: '66990.00',
        cover_image_url: `/media/owned-${owner}-${id}.webp`,
      },
    })
    let current = 7
    // Only the account-7 request at the bigger page size is held back: it is the
    // response that arrives after the session has already changed.
    let heldPageSize: number | null = null
    const gateControl: { open: (() => void) | null } = { open: null }
    let gate: Promise<void> | null = null
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname !== '/api/v1/profile/reviews') return json({ detail: 'Not found' }, 404)
      const page = Number(url.searchParams.get('page') || 1)
      const pageSize = Number(url.searchParams.get('page_size') || 10)
      const owner = current
      const total = owner === 7 ? 1 : 2
      // The body is built for the account that sent the request, so a delayed
      // answer still carries that account's data.
      const count = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize))
      const body = {
        items: Array.from({ length: count }, (_, index) => ownedReview((owner - 6) * 100 + index + 1, owner)),
        total,
        page,
        page_size: pageSize,
        total_pages: Math.max(1, Math.ceil(total / pageSize)),
      }
      if (gate && owner === 7 && pageSize === heldPageSize) await gate
      return json(body)
    })
    vi.stubGlobal('fetch', fetchMock)

    signIn()
    queryClient.setQueryData(['/api/v1/products', { page: 1 }], { items: ['public'] })
    renderPage('/account/reviews', { client: queryClient })
    expect(await screen.findByText('Отзыв аккаунта 7')).toBeTruthy()

    // A second account-7 request is left in flight while the session changes.
    heldPageSize = 20
    gate = new Promise((resolve) => { gateControl.open = resolve })
    fireEvent.change(screen.getByLabelText('Показывать по'), { target: { value: '20' } })
    await waitFor(() => expect(lastReviewCall(fetchMock).searchParams.get('page_size')).toBe('20'))

    // The session change drops the private cache, exactly like logout does.
    current = 8
    clearPrivateQueryCache()
    useAccountStore.setState({ activeAccountId: '8', accounts: { '8': { account: { ...account, id: '8' } } } })

    // Account 7's reviews are gone at once: nothing of them may stand in for the
    // new account's list while its response is on the way.
    await waitFor(() => expect(screen.queryByText('Отзыв аккаунта 7')).toBeNull())
    expect(screen.queryByText('Товар аккаунта 7')).toBeNull()

    // Only account 8's reviews arrive for account 8.
    expect(await screen.findAllByText('Отзыв аккаунта 8')).toHaveLength(2)
    expect(screen.queryByText('Отзыв аккаунта 7')).toBeNull()

    // The late account-7 answer cannot repopulate the list of account 8.
    gateControl.open?.()
    await waitFor(() => expect(reviewCalls(fetchMock).length).toBeGreaterThan(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByText('Отзыв аккаунта 7')).toBeNull()
    expect(screen.queryByText('Товар аккаунта 7')).toBeNull()
    expect(screen.getAllByText('Отзыв аккаунта 8')).toHaveLength(2)

    // Public catalog data belongs to no session and is untouched.
    expect(queryClient.getQueryData(['/api/v1/products', { page: 1 }])).toEqual({ items: ['public'] })
  })
})
