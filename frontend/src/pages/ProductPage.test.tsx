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
const notifiedKeys = () => notifications.getVisible().map((item) => item.messageKey)

vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))
// `window.location` is non-configurable in jsdom, so the departure the purchase
// confirmation performs is observed through the project's own helpers: a direct
// purchase reloads the product page and must never open the homepage.
const reloadPage = vi.hoisted(() => vi.fn())
const goHome = vi.hoisted(() => vi.fn())
vi.mock('../utils/reloadPage', () => ({ reloadPage }))
vi.mock('../utils/goHome', () => ({ goHome }))
const setup = (slug = 'cpu-ryzen-5-7600') => render(<MemoryRouter initialEntries={[`/products/${slug}`]}><Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes></MemoryRouter>)

/**
 * The specifications panel, scoped by its own heading.
 *
 * A characteristic value is legitimately rendered twice on this page: once in the
 * product header summary and once in the specification table. Assertions about
 * the specification rows query the table they are meant to verify.
 */
function specsPanel() {
  const heading = screen.getByRole('heading', { name: 'Характеристики' })
  const section = heading.closest('section')
  if (!section) throw new Error('specifications section missing')
  return within(section)
}
beforeEach(() => { reloadPage.mockClear(); goHome.mockClear(); mockCatalogFetch(); useAccountStore.setState({ accounts: {}, activeAccountId: null }); useUIStore.setState({ authModalOpen: false }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
describe('server product page', () => {
  it('renders description, price and specs from the product response', async () => {
    setup()
    expect(await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })).toBeTruthy()
    expect(screen.getByText('Server description')).toBeTruthy()
    expect(screen.getByText(/18\s*990/)).toBeTruthy()
    // The header summary shows the same unit, so the row is asserted in the table.
    expect(specsPanel().getByText('5.1 ГГц')).toBeTruthy()
    const availability = screen.getByText('В наличии')
    expect(availability.className).toContain('text-emerald-500')
    expect(availability.querySelector('span')?.className).toContain('bg-emerald-500')
  })
  it('renders the show_in_details characteristic rows and never internal metadata', async () => {
    setup('gaming-pc-powerplay')
    expect(await screen.findByText('Кэш L3')).toBeTruthy()
    // The header summary repeats the first rows, so the row is asserted in the table.
    expect(specsPanel().getByText('32 МБ')).toBeTruthy()
    expect(screen.getByText('Техпроцесс')).toBeTruthy()
    expect(screen.queryByText(/test-fixture-must-not-render/)).toBeNull()
    // Technical (compatibility-engine) keys must not be shown as customer specs.
    expect(screen.queryByText('socket')).toBeNull()
    // The section keeps its collapse/expand behaviour with more than four rows.
    expect(screen.queryByText('Максимальная температура')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Все характеристики' }))
    expect(screen.getByText('Максимальная температура')).toBeTruthy()
    expect(screen.getByText('95 °C')).toBeTruthy()
  })
  it('shows and copies the server SKU', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    setup()
    const button = await screen.findByRole('button', { name: /SKU-TEST-13/ })
    fireEvent.click(button)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('SKU-TEST-13'))
    // The real result of the clipboard helper is what the user is told.
    await waitFor(() => expect(notifiedKeys()).toEqual(['notifications.clipboard.article_copied']))
  })

  it('never claims a copied SKU when the clipboard rejected the write', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })
    setup()
    fireEvent.click(await screen.findByRole('button', { name: /SKU-TEST-13/ }))
    await waitFor(() => expect(notifiedKeys()).toEqual(['notifications.clipboard.article_copy_failed']))
  })

  it('reports the shared product link through the global notification', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Поделиться товаром' }))
    await waitFor(() => expect(notifiedKeys()).toEqual(['notifications.clipboard.link_copied']))
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/products/cpu-ryzen-5-7600'))
  })

  it('uses muted availability styling when the product is out of stock', async () => {
    const catalogFetch = vi.mocked(fetch)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const result = await catalogFetch(url)
      if (url.endsWith('/products/cpu-ryzen-5-7600')) {
        return new Response(JSON.stringify({ ...await result.json(), stock_quantity: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return result
    }))
    setup()
    const label = await screen.findByText('Нет в наличии')
    expect(label.className).toContain('text-text-muted')
    expect(label.querySelector('span')?.className).toContain('bg-text-muted')
    expect((screen.getByRole('button', { name: 'Купить сейчас' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('derives the quantity from the live stock when a background refetch lowers it', async () => {
    // The detail fixture ships `stock_quantity: 5`; the second answer reports 2.
    const catalogFetch = vi.mocked(fetch)
    let stock = 5
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const result = await catalogFetch(url)
      if (url.endsWith('/products/cpu-ryzen-5-7600')) {
        return new Response(JSON.stringify({ ...await result.json(), stock_quantity: stock }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return result
    }))
    const client = createTestQueryClient()
    render(
      <MemoryRouter initialEntries={['/products/cpu-ryzen-5-7600']}>
        <Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes>
      </MemoryRouter>,
      { client },
    )

    // The visitor asks for three of the five available units.
    const increase = await screen.findByRole('button', { name: 'Увеличить количество: AMD Ryzen 5 7600' })
    fireEvent.click(increase)
    fireEvent.click(screen.getByRole('button', { name: 'Увеличить количество: AMD Ryzen 5 7600' }))
    expect(screen.getByLabelText('Количество: 3')).toBeTruthy()

    // The stock shrinks while the page is open: the displayed quantity follows the
    // live bound during render, without a state write from an effect.
    stock = 2
    await act(async () => { await client.invalidateQueries() })
    await waitFor(() => expect(screen.getByLabelText('Количество: 2')).toBeTruthy())

    // The bound stays enforced: the quantity can no longer be raised past the stock.
    const raise = screen.getByRole('button', { name: 'Увеличить количество: AMD Ryzen 5 7600' }) as HTMLButtonElement
    expect(raise.disabled).toBe(true)
    fireEvent.click(raise)
    expect(screen.getByLabelText('Количество: 2')).toBeTruthy()
    // It can still be lowered, and that stays a real user choice.
    fireEvent.click(screen.getByRole('button', { name: 'Уменьшить количество: AMD Ryzen 5 7600' }))
    expect(screen.getByLabelText('Количество: 1')).toBeTruthy()
  })
  it('replaces the page with the fullscreen 404 when the product does not exist', async () => {
    setup('missing')
    // A missing product detail is a page-blocking 404: the page is replaced instead of
    // showing a message between the Header and the Footer.
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Страница не найдена')
    expect(screen.getByText('Возможно, ссылка устарела или страница была удалена.')).toBeTruthy()
    expect(screen.getByText('404')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Server description')).toBeNull()
  })

  it.each([
    [403, 'Доступ запрещён'],
    [429, 'Слишком много запросов'],
    [500, 'Внутренняя ошибка сервера'],
    [503, 'Сервис временно недоступен'],
  ])('replaces a page-blocking %i product response with the fullscreen page', async (status, title) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'blocked' }), { status, headers: { 'Content-Type': 'application/json' } })))
    setup()

    expect(await screen.findByRole('heading', { level: 2 })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(title)
    expect(screen.getByText(String(status))).toBeTruthy()
    expect(screen.queryByText('Server description')).toBeNull()
  })

  it('keeps local error handling for a status that is not a fullscreen page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'unprocessable' }), { status: 422, headers: { 'Content-Type': 'application/json' } })))
    setup()

    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить')
    expect(screen.queryByText('Приносим извинения')).toBeNull()
  })

  it('keeps the loaded page when a background refetch of the product fails', async () => {
    const catalogFetch = vi.mocked(fetch)
    const client = createTestQueryClient()
    let failing = false
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (failing && /\/products\/cpu-ryzen-5-7600$/.test(String(url))) {
        return new Response(JSON.stringify({ detail: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(url, init)
    })
    vi.stubGlobal('fetch', mock)
    render(<MemoryRouter initialEntries={['/products/cpu-ryzen-5-7600']}><Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes></MemoryRouter>, { client })

    expect(await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })).toBeTruthy()
    failing = true
    await act(async () => { await client.refetchQueries({ queryKey: ['/api/v1/products/cpu-ryzen-5-7600'] }) })

    // Retained data still renders the page; a failed refetch must not unmount it.
    expect(screen.getByRole('heading', { name: 'AMD Ryzen 5 7600' })).toBeTruthy()
    expect(screen.queryByText('Внутренняя ошибка сервера')).toBeNull()
    expect(screen.queryByText('Приносим извинения')).toBeNull()
    expect(screen.getByRole('button', { name: 'Купить сейчас' })).toBeTruthy()
  })

  it('never replays a failed purchase mutation', async () => {
    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    const catalogFetch = vi.mocked(fetch)
    let purchases = 0
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/cart/buy-now')) {
        purchases += 1
        return new Response(JSON.stringify({ detail: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/reviews/my')) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/is_favorited')) return new Response('{"is_favorited":false}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      return catalogFetch(url, init)
    })
    vi.stubGlobal('fetch', mock)
    setup()
    const button = await screen.findByRole('button', { name: 'Купить сейчас' })
    fireEvent.click(button)

    await waitFor(() => expect(purchases).toBe(1))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(purchases).toBe(1)
    // The page and its data stay in place: a mutation error is not a page failure.
    expect(screen.getByRole('heading', { name: 'AMD Ryzen 5 7600' })).toBeTruthy()
  })
  it('requests authentication when a guest adds a product', async () => {
    setup()
    await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить в корзину' }))
    expect(useUIStore.getState().authModalOpen).toBe(true)
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/cart/products'))).toBe(false)
  })
  it('retries an uncertain buy-now request with the same key, then uses a new key for a new purchase', async () => {
    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    const catalogFetch = vi.mocked(fetch)
    const keys: string[] = []
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/cart/buy-now')) {
        keys.push(JSON.parse(String(init.body)).idempotency_key)
        if (keys.length === 1) throw new TypeError('network disconnected')
        return new Response(JSON.stringify({ order: { id: keys.length, user_id: 7, status: 'completed_demo', total_amount: '1.00', item_count: 1, items: [], created_at: '2026-01-01T00:00:00Z' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/reviews/my')) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/is_favorited')) return new Response('{"is_favorited":false}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      return catalogFetch(url)
    })
    vi.stubGlobal('fetch', mock)
    setup()
    const button = await screen.findByRole('button', { name: 'Купить сейчас' })
    fireEvent.click(button)
    await waitFor(() => expect(keys).toHaveLength(1))
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(keys).toHaveLength(2))
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(keys).toHaveLength(3))
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[1])
  })
  it('does not insert a review when the server rejects it', async () => {
    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    const catalogFetch = vi.mocked(fetch)
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/reviews/my')) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/is_favorited')) return new Response('{"is_favorited":false}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/reviews') && init.method === 'POST') return new Response('{"detail":"purchase required"}', { status: 403, headers: { 'Content-Type': 'application/json' } })
      return catalogFetch(url)
    })
    vi.stubGlobal('fetch', mock)
    setup()
    await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })
    const write = await screen.findByRole('button', { name: 'Оставить отзыв' }) as HTMLButtonElement
    await waitFor(() => expect(write.disabled).toBe(false))
    fireEvent.click(write)
    fireEvent.change(screen.getByLabelText('Текст отзыва'), { target: { value: 'My review text' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Не удалось загрузить'))
    expect(screen.queryByText('My review text', { selector: 'p' })).toBeNull()
    expect(mock.mock.calls.some(([url, init]) => url.endsWith('/reviews') && init.method === 'POST')).toBe(true)
  })
  it('updates the favorite state only after the server confirms it', async () => {    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    const catalogFetch = vi.mocked(fetch)
    let favorited = false
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/reviews/my')) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/is_favorited')) return new Response(JSON.stringify({ is_favorited: favorited }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (/\/favorites\/\d+$/.test(url) && init.method === 'POST') {
        favorited = true
        return new Response(JSON.stringify({ user_id: 7, product_id: 13, product_slug: 'cpu-ryzen-5-7600', product_name: 'AMD Ryzen 5 7600', created_at: '2026-01-01T00:00:00Z' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(url)
    })
    vi.stubGlobal('fetch', mock)
    setup()
    await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })
    const button = screen.getByRole('button', { name: 'В избранное' }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(favorited).toBe(true))
    expect(await screen.findByRole('button', { name: 'Убрать из избранного' })).toBeTruthy()
  })
  it('keeps the favorite control disabled until the refetched state is on screen', async () => {
    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    const catalogFetch = vi.mocked(fetch)
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
    let favorited = false
    let holdRefetch = false
    let releaseRefetch: ((response: Response) => void) | null = null
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/reviews/my')) return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/is_favorited')) {
        // The refetch that follows the toggle stays open: the mutation must not
        // finish before its own invalidation has refreshed this state.
        if (holdRefetch) return new Promise<Response>((resolve) => { releaseRefetch = resolve })
        return json({ is_favorited: favorited })
      }
      if (/\/favorites\/\d+$/.test(url) && init.method === 'POST') {
        favorited = true
        holdRefetch = true
        return json({ user_id: 7, product_id: 13, product_slug: 'cpu-ryzen-5-7600', product_name: 'AMD Ryzen 5 7600', created_at: '2026-01-01T00:00:00Z' })
      }
      return catalogFetch(url, init)
    })
    vi.stubGlobal('fetch', mock)
    setup()
    await screen.findByRole('heading', { name: 'AMD Ryzen 5 7600' })
    const button = screen.getByRole('button', { name: 'В избранное' }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)

    // The server accepted the toggle, but the new state is not on screen yet:
    // the control keeps the old label and cannot submit a conflicting request.
    await waitFor(() => expect(favorited).toBe(true))
    const pending = screen.getByRole('button', { name: 'В избранное' }) as HTMLButtonElement
    expect(pending.disabled).toBe(true)

    await act(async () => { releaseRefetch?.(json({ is_favorited: true })) })
    const settled = await screen.findByRole('button', { name: 'Убрать из избранного' }) as HTMLButtonElement
    await waitFor(() => expect(settled.disabled).toBe(false))
  })
})

describe('product reviews request states', () => {
  const reviewItem = {
    id: 501, product_id: 13, product_slug: 'cpu-ryzen-5-7600', product_name: 'AMD Ryzen 5 7600',
    user_id: 101, source: 'user', author_name: null, reviewer_name: 'Клиент 1', rating: 5,
    body: 'Проверенный отзыв', is_published: true, store_reply: null,
    displayed_at: '2026-11-17T14:30:00Z', created_at: '2026-11-17T14:30:00Z', updated_at: '2026-11-17T14:30:00Z',
  }
  const reviewsPage = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 50, total_pages: 1, average_rating: items.length ? 5 : 0 })

  it('does not claim an empty review list when the request fails, and recovers on retry', async () => {
    const catalogFetch = vi.mocked(fetch)
    let failing = true
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (/\/reviews$/.test(new URL(url, 'http://localhost').pathname)) {
        return failing
          ? new Response(JSON.stringify({ detail: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify(reviewsPage([reviewItem])), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(url, init)
    })
    vi.stubGlobal('fetch', mock)
    setup()

    const retry = await screen.findByRole('button', { name: 'Повторить' })
    expect(screen.queryByText('Отзывов пока нет. Вы можете оставить первый.')).toBeNull()
    expect(screen.queryByText('Проверенный отзыв')).toBeNull()

    failing = false
    fireEvent.click(retry)

    expect(await screen.findByText('Проверенный отзыв')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
  })

  it('keeps a cached review list visible during a background refetch', async () => {
    const catalogFetch = vi.mocked(fetch)
    const client = createTestQueryClient()
    let pending = false
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      const isReviews = /\/reviews$/.test(new URL(url, 'http://localhost').pathname)
      if (isReviews && pending) return new Promise<Response>(() => {})
      if (isReviews) {
        return new Response(JSON.stringify(reviewsPage([reviewItem])), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return catalogFetch(url, init)
    })
    vi.stubGlobal('fetch', mock)
    render(<MemoryRouter initialEntries={['/products/cpu-ryzen-5-7600']}><Routes><Route path="/products/:slug" element={<ProductPage />} /></Routes></MemoryRouter>, { client })

    expect(await screen.findByText('Проверенный отзыв')).toBeTruthy()
    pending = true
    await act(async () => { void client.refetchQueries({ queryKey: ['product-reviews', 13] }) })

    expect(screen.getByText('Проверенный отзыв')).toBeTruthy()
    expect(screen.queryByTestId('product-reviews-skeleton')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
  })
})

describe('product purchase confirmation', () => {
  const signedIn = () => useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
  const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  /** Minimum order payload the generated client accepts as a confirmed purchase. */
  const serverOrder = (id: number, itemCount: number, total: string) => ({
    order: { id, user_id: 7, status: 'completed_demo', total_amount: total, item_count: itemCount, items: [], created_at: '2026-01-01T00:00:00Z' },
  })
  /**
   * Product page whose buy-now answer is owned by the test.
   * Returns the list of purchase requests the page actually sent.
   */
  const withPurchase = (answer: () => Response) => {
    const catalogFetch = vi.mocked(fetch)
    const purchases: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/cart/buy-now')) { purchases.push('buy'); return answer() }
      if (url.endsWith('/reviews/my')) return response(null)
      if (url.endsWith('/is_favorited')) return response({ is_favorited: false })
      return catalogFetch(url, init)
    }))
    return purchases
  }

  it('opens the confirmation with the order the server created', async () => {
    signedIn()
    withPurchase(() => response(serverOrder(42, 2, '89990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    const dialog = await screen.findByRole('dialog')

    expect(within(dialog).getByText('Спасибо!')).toBeTruthy()
    expect(within(dialog).getByText(/#000042/)).toBeTruthy()
    expect(within(dialog).getByText(/на 2 товара/)).toBeTruthy()
    expect(within(dialog).getByText(/89\s*990/)).toBeTruthy()
    // The legacy inline banner is gone: one «Спасибо!» on the page, inside the dialog.
    expect(screen.getAllByText('Спасибо!')).toHaveLength(1)
  })

  it('shows the confirmed quantity, never the local quantity control', async () => {
    signedIn()
    withPurchase(() => response(serverOrder(9, 3, '59990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    const dialog = await screen.findByRole('dialog')

    expect(within(dialog).getByText(/на 3 товара/)).toBeTruthy()
    // The page still shows the quantity the customer had selected.
    expect(screen.getByLabelText(/Количество: 1/)).toBeTruthy()
  })

  it('closing leaves the product page in place and repeats no purchase', async () => {
    signedIn()
    const purchases = withPurchase(() => response(serverOrder(42, 1, '18990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The customer's dismissal reloads the current product page exactly once and
    // never sends the customer to the homepage…
    expect(reloadPage).toHaveBeenCalledTimes(1)
    expect(goHome).not.toHaveBeenCalled()
    // …the same product page is still rendered and no second order was requested.
    expect(screen.getByRole('heading', { name: 'AMD Ryzen 5 7600' })).toBeTruthy()
    expect(purchases).toHaveLength(1)
  })

  it('reloads once when Escape and a backdrop press arrive together', async () => {
    signedIn()
    const purchases = withPurchase(() => response(serverOrder(42, 1, '18990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    await screen.findByRole('dialog')

    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement)

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(reloadPage).toHaveBeenCalledTimes(1)
    expect(goHome).not.toHaveBeenCalled()
    expect(purchases).toHaveLength(1)
  })

  it('never reloads for a rejected purchase', async () => {
    signedIn()
    withPurchase(() => response({ detail: 'boom' }, 500))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(reloadPage).not.toHaveBeenCalled()
    expect(goHome).not.toHaveBeenCalled()
  })

  it('never reloads when the session ends with the confirmation open', async () => {
    signedIn()
    withPurchase(() => response(serverOrder(42, 1, '18990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    act(() => useAccountStore.setState({ accounts: {}, activeAccountId: null }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The dialog left on its own: no customer dismissal, no reload.
    expect(reloadPage).not.toHaveBeenCalled()
    expect(goHome).not.toHaveBeenCalled()
  })

  it('never opens the confirmation for a rejected purchase', async () => {
    signedIn()
    withPurchase(() => response({ detail: 'boom' }, 500))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sends one request for two clicks in the same tick', async () => {
    signedIn()
    const purchases = withPurchase(() => response(serverOrder(42, 1, '18990.00')))
    setup()

    const button = await screen.findByRole('button', { name: 'Купить сейчас' })
    fireEvent.click(button)
    fireEvent.click(button)

    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(purchases).toHaveLength(1)
  })

  it('dismisses the confirmed purchase when the session changes', async () => {
    signedIn()
    withPurchase(() => response(serverOrder(42, 1, '18990.00')))
    setup()

    fireEvent.click(await screen.findByRole('button', { name: 'Купить сейчас' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    act(() => useAccountStore.setState({ accounts: {}, activeAccountId: null }))

    // The session is gone, so the private order leaves the DOM in this very commit:
    // no exit animation may keep the previous account's details on screen.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/#000042/)).toBeNull()
    expect(reloadPage).not.toHaveBeenCalled()
    expect(goHome).not.toHaveBeenCalled()
  })
})
