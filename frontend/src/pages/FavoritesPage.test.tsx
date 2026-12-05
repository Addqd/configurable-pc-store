import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { createTestQueryClient, render } from '../test-utils'
import { FavoritesPage } from './FavoritesPage'
import { PAGE_SIZE } from '../data/catalogModel'
import { isPrivateQueryKey } from '../api/queryClient'
import { useAccountStore } from '../stores/accountStore'
import { useCartStore } from '../stores/cartStore'
import { useUIStore } from '../stores/uiStore'

vi.mock('../components/Header', () => ({ Header: () => <div data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div data-testid="footer" /> }))

const account = { id: '7', username: 'qa', email: 'qa@example.com', displayName: 'QA', avatar: '', createdAt: 0 }

/** One server summary of the favorites endpoint. */
const summary = (id: number) => ({
  id,
  slug: `fav-product-${id}`,
  name: `Избранный товар ${id}`,
  price: '19990.00',
  color: 'Чёрный',
  graphics_chip_brand: null,
  short_characteristics: [
    {
      code: 'chip', name: 'Чип', data_type: 'string', editor: 'select', unit: null, sort_order: 0,
      is_required: false, show_in_short: true, show_in_details: true, value: 'AD102',
      options: [{ option_id: 1, value: 'AD102', quantity: 1 }], display_value: 'AD102',
    },
  ],
  on_sale: false,
  is_active: true,
  cover_image_url: '/placeholder.jpg',
  images: [],
  average_rating: 4.5,
  review_count: 12,
  category: { id: 1, slug: 'gpu', name: 'Видеокарты', sort_order: 0 },
  product_type: { id: 1, category_id: 1, slug: 'gaming', name: 'Игровая' },
  manufacturer: { id: 1, slug: 'gainward', name: 'Gainward' },
})

const filterOptions = {
  categories: [
    { id: 1, slug: 'gpu', name: 'Видеокарты', sort_order: 0 },
    { id: 2, slug: 'cpu', name: 'Процессоры', sort_order: 1 },
  ],
  types: [{ id: 1, category_id: 1, slug: 'gaming', name: 'Игровая' }],
  colors: ['Белый', 'Чёрный'],
  manufacturers: [{ id: 1, slug: 'gainward', name: 'Gainward' }],
}

/**
 * Dependent metadata of the mocked endpoint: types and colors narrow with the
 * selected categories. Categories narrow too, exactly like a page that trusted the
 * dependent answer blindly — the page itself has to keep the complete pool.
 */
function dependentOptions(slugs: string[]) {
  if (!slugs.length) return filterOptions
  return {
    ...filterOptions,
    categories: filterOptions.categories.filter(category => slugs.includes(category.slug)),
    colors: slugs.includes('gpu') ? ['Чёрный'] : ['Белый'],
  }
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

interface FavoritesMockOptions {
  total?: number
  items?: number
  failProducts?: boolean
  productErrorStatus?: number
  failFilters?: boolean
}

function mockFavoritesFetch({ total = 51, items = PAGE_SIZE, failProducts = false, productErrorStatus = 500, failFilters = false }: FavoritesMockOptions = {}) {
  let fail = failProducts
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/v1/favorites/products') {
      if (fail) return json({ detail: 'boom' }, productErrorStatus)
      const page = Number(url.searchParams.get('page') || 1)
      const pageSize = Number(url.searchParams.get('page_size') || PAGE_SIZE)
      const pageTotal = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize))
      return json({
        items: Array.from({ length: Math.min(items, pageTotal) }, (_, index) => summary(page * 100 + index)),
        total, page, page_size: pageSize, total_pages: Math.max(1, Math.ceil(total / pageSize)),
      })
    }
    if (url.pathname === '/api/v1/favorites/filters') {
      if (failFilters) return json({ detail: 'boom' }, 500)
      const selected = (url.searchParams.get('categories') || '').split(',').filter(Boolean)
      return json(dependentOptions(selected))
    }
    if (url.pathname === '/api/v1/cart') return json({ id: 1, items: [], item_count: 0 })
    if (url.pathname === '/api/v1/cart/products') return json({ id: 1, items: [], item_count: 1 })
    return json({ detail: 'Not found' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, recover: () => { fail = false } }
}

const favoritesCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter(url => url.includes('/api/v1/favorites/products'))

/** The `categories` query parameter of every favorites products request. */
const requestedCategories = (fetchMock: ReturnType<typeof vi.fn>) =>
  favoritesCalls(fetchMock).map(url => new URL(url, 'http://localhost').searchParams.get('categories'))

function renderPage(path = '/account/favorites', client?: QueryClient) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/account/favorites" element={<FavoritesPage />} />
        <Route path="/catalog" element={<div data-testid="catalog-page" />} />
        <Route path="/" element={<div data-testid="home-page" />} />
      </Routes>
    </MemoryRouter>,
    client ? { client } : undefined,
  )
}

beforeEach(() => {
  useAccountStore.setState({ activeAccountId: null, accounts: {} })
  useCartStore.setState({ activeAccountId: null, items: [], orders: [], favorites: [], nextOrderId: 1 })
  useUIStore.setState({ authModalOpen: false, profileOpen: false })
  document.cookie = 'csrf_token=; Max-Age=0; path=/'
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const signIn = () => useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account } } })

describe('favorites page — signed in', () => {
  it('renders the favorites heading, the filter toolbar and a full page of favorites', async () => {
    signIn()
    mockFavoritesFetch()
    renderPage()

    const heading = await screen.findByRole('heading', { level: 1, name: 'Моё избранное' })
    // Tektur is scoped to the new heading through its own class.
    expect(heading.className).toContain('pc-favorites-title')
    const grid = await screen.findByTestId('favorites-grid')
    // 51 favorites at the shared 30-item page size → a full first page of 30.
    expect(within(grid).getAllByRole('article')).toHaveLength(30)
    expect(screen.getByText('Найдено 51 товар')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Фильтры' })).toBeTruthy()
    expect(screen.getByTestId('favorites-pagination')).toBeTruthy()
  })

  it('requests exactly one shared catalog page of favorites from the private endpoint', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch()
    renderPage()
    await screen.findByTestId('favorites-grid')
    expect(PAGE_SIZE).toBe(30)
    expect(favoritesCalls(fetchMock)[0]).toContain('page_size=30')
    expect(favoritesCalls(fetchMock)[0]).toContain('/api/v1/favorites/products')
    // The public catalogue and the private favorites list share one page size.
    expect(favoritesCalls(fetchMock)[0]).not.toContain('page_size=49')
  })

  it('shows the remaining favorites on the second page and none twice', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch({ total: 51 })
    renderPage()
    const firstGrid = await screen.findByTestId('favorites-grid')
    const firstIds = within(firstGrid).getAllByRole('article').map(card => card.querySelector('a')?.getAttribute('href') ?? '')
    expect(firstIds).toHaveLength(30)

    const pagination = screen.getByTestId('favorites-pagination')
    fireEvent.click(within(pagination).getByRole('link', { name: /2/ }))

    await waitFor(() => {
      const cards = within(screen.getByTestId('favorites-grid')).getAllByRole('article')
      expect(cards).toHaveLength(21)
    })
    const secondIds = within(screen.getByTestId('favorites-grid')).getAllByRole('article')
      .map(card => card.querySelector('a')?.getAttribute('href') ?? '')
    expect(secondIds.filter(id => firstIds.includes(id))).toEqual([])
    expect(new Set([...firstIds, ...secondIds]).size).toBe(51)
    expect(favoritesCalls(fetchMock).some(url => url.includes('page=2') && url.includes('page_size=30'))).toBe(true)
  })

  it('sends URL filters and the page to the favorites endpoint', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch()
    renderPage('/account/favorites?category=gpu&page=2&sort=price_asc')
    await waitFor(() => expect(favoritesCalls(fetchMock).some(url => url.includes('page=2'))).toBe(true))
    const call = favoritesCalls(fetchMock).find(url => url.includes('page=2'))!
    expect(call).toContain('categories=gpu')
    expect(call).toContain('sort=price_asc')
  })

  it('clamps an out-of-range page instead of showing an empty favorites page', async () => {
    signIn()
    mockFavoritesFetch({ total: 51 })
    const { container } = renderPage('/account/favorites?page=99')
    await screen.findByTestId('favorites-grid')
    // The grid shows the real last page, never a misleading empty result.
    expect(within(screen.getByTestId('favorites-grid')).getAllByRole('article')).toHaveLength(21)
    expect(screen.queryByRole('heading', { name: 'Ничего не найдено' })).toBeNull()
    expect(container.querySelector('[data-testid="favorites-pagination"]')).toBeTruthy()
  })

  it('adds a favorite product to the cart from its card', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch()
    renderPage()
    const grid = await screen.findByTestId('favorites-grid')
    fireEvent.click(within(grid).getAllByRole('button', { name: /Добавить в корзину/ })[0])
    await waitFor(() => expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/cart/products')),
    ).toBe(true))
  })
})

describe('favorites page — states', () => {
  it('shows the dedicated favorites skeleton while the page loads', async () => {
    signIn()
    mockFavoritesFetch()
    renderPage()
    expect(await screen.findByTestId('favorites-grid-skeleton')).toBeTruthy()
  })

  it('shows the approved empty state with the exact Russian text and hides filters', async () => {
    signIn()
    mockFavoritesFetch({ total: 0, items: 0 })
    renderPage()

    expect(await screen.findByText('Вы ещё не добавили товары в избранное')).toBeTruthy()
    expect(screen.getByText('Перейдите в каталог и найдите там понравившийся товар, чтобы добавить его в избранное.')).toBeTruthy()
    const cta = screen.getByRole('link', { name: 'Перейти в каталог' })
    expect(cta.getAttribute('href')).toBe('/catalog')
    // Empty favorites are not a filtered result: no toolbar, grid or pagination.
    expect(screen.queryByRole('button', { name: 'Фильтры' })).toBeNull()
    expect(screen.queryByTestId('favorites-grid')).toBeNull()
    expect(screen.queryByTestId('favorites-pagination')).toBeNull()
    // The empty heading is Tektur, the description and the link are interface text.
    expect(screen.getByRole('heading', { level: 2, name: 'Вы ещё не добавили товары в избранное' }).className).toContain('pc-favorites-empty-title')
    expect(screen.getByText(/Перейдите в каталог и найдите/).className).toContain('pc-favorites-empty-text')
    expect(cta.className).toContain('pc-favorites-empty-text')
  })

  it('treats a filtered empty result as "nothing found", not as no favorites', async () => {
    signIn()
    mockFavoritesFetch({ total: 0, items: 0 })
    renderPage('/account/favorites?category=gpu')

    expect(await screen.findByText('Ничего не найдено')).toBeTruthy()
    expect(screen.queryByText('Вы ещё не добавили товары в избранное')).toBeNull()
    expect(screen.getByRole('button', { name: 'Фильтры' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Сбросить' })).toBeTruthy()
  })

  it('shows a retry on failure and never an empty favorites list', async () => {
    signIn()
    // A status outside the fullscreen set (400) stays a local error, exactly like
    // the catalog page: a failed request is never reported as an empty list.
    const { fetchMock, recover } = mockFavoritesFetch({ failProducts: true, productErrorStatus: 400 })
    renderPage()

    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить данные')
    expect(screen.queryByText('Вы ещё не добавили товары в избранное')).toBeNull()
    // The storefront chrome belongs to the normal favorites route.
    expect(screen.getByTestId('header')).toBeTruthy()
    expect(screen.getByTestId('footer')).toBeTruthy()

    recover()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByTestId('favorites-grid')).toBeTruthy()
    expect(favoritesCalls(fetchMock).length).toBeGreaterThan(1)
  })

  it('uses the existing fullscreen error page for an approved server status', async () => {
    signIn()
    mockFavoritesFetch({ failProducts: true, productErrorStatus: 500 })
    renderPage()

    expect(await screen.findByText('Приносим извинения')).toBeTruthy()
    expect(screen.queryByText('Вы ещё не добавили товары в избранное')).toBeNull()
  })

  it('keeps every favourite category selectable while the dependent metadata narrows', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch()
    renderPage()

    await screen.findByTestId('favorites-grid')
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    const dialog = await screen.findByRole('dialog', { name: 'Фильтры' })
    const category = (name: string) =>
      within(screen.getByRole('dialog', { name: 'Фильтры' })).getByRole('checkbox', { name }) as HTMLInputElement

    // Step 1: GPUs are selected; the dependent request answers with a narrower
    // category list and narrower colors.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Видеокарты' }))
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Белый' })).toBeNull())

    // Step 2: the CPU category is still offered and selectable.
    expect(category('Процессоры').checked).toBe(false)
    expect(category('Процессоры').disabled).toBe(false)

    // Step 3: both categories selected and applied.
    fireEvent.click(category('Процессоры'))
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(requestedCategories(fetchMock)).toContain('gpu,cpu'))
  })

  it('keeps the approved empty state when only the sorting changed', async () => {
    signIn()
    const { fetchMock } = mockFavoritesFetch({ total: 0, items: 0 })
    renderPage('/account/favorites?sort=price_asc')

    expect(await screen.findByText('Вы ещё не добавили товары в избранное')).toBeTruthy()
    expect(screen.getByText('Перейдите в каталог и найдите там понравившийся товар, чтобы добавить его в избранное.')).toBeTruthy()
    // Sorting is not filtering: no «Ничего не найдено», no reset, no toolbar.
    expect(screen.queryByText('Ничего не найдено')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Фильтры' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Сбросить' })).toBeNull()
    const first = favoritesCalls(fetchMock)[0]
    expect(new URL(first, 'http://localhost').searchParams.get('sort')).toBe('price_asc')
  })

  it('renders the empty-state call to action as a plain text link', async () => {
    signIn()
    mockFavoritesFetch({ total: 0, items: 0 })
    renderPage()

    const cta = await screen.findByRole('link', { name: 'Перейти в каталог' })
    expect(cta.getAttribute('href')).toBe('/catalog')
    // Inter interface text in the theme-aware link colour, underlined on hover.
    expect(cta.className).toContain('pc-favorites-empty-text')
    expect(cta.className).toContain('text-primary')
    expect(cta.className).toContain('hover:underline')
    // Not a filled primary button: no background, no button box, no icon.
    for (const filled of ['bg-primary', 'rounded-lg', 'px-6', 'h-11', 'text-white']) {
      expect(cta.className).not.toContain(filled)
    }
    expect(cta.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Перейти в каталог' })).toBeNull()
  })

  it('keeps the grid when only the filter metadata fails', async () => {
    signIn()
    mockFavoritesFetch({ failFilters: true })
    renderPage()
    expect(await screen.findByTestId('favorites-grid')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toContain('Фильтры недоступны')
  })
})

describe('favorites page — fullscreen errors', () => {
  const statuses: [number, string][] = [
    [403, 'Доступ запрещён'],
    [404, 'Страница не найдена'],
    [429, 'Слишком много запросов'],
    [500, 'Внутренняя ошибка сервера'],
    [503, 'Сервис временно недоступен'],
  ]

  it.each(statuses)('replaces the whole favorites route for %i', async (status, title) => {
    signIn()
    mockFavoritesFetch({ failProducts: true, productErrorStatus: status })
    renderPage()

    // The existing, unchanged error page renders its heading, its status title and
    // its numeric code.
    expect(await screen.findByText('Приносим извинения')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: title })).toBeTruthy()
    expect(screen.getByText(String(status))).toBeTruthy()

    // No storefront chrome around the fullscreen error.
    expect(screen.queryByTestId('header')).toBeNull()
    expect(screen.queryByTestId('footer')).toBeNull()

    // No normal favorites UI either: no title, back button, toolbar, grid or pager.
    expect(screen.queryByRole('heading', { level: 1, name: 'Моё избранное' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Фильтры' })).toBeNull()
    expect(screen.queryByTestId('favorites-grid')).toBeNull()
    expect(screen.queryByTestId('favorites-pagination')).toBeNull()
    expect(screen.queryByTestId('favorites-grid-skeleton')).toBeNull()
    // The only «Назад» left is the error page's own action.
    expect(screen.getAllByRole('button', { name: 'Назад' })).toHaveLength(1)
  })

  it('leaves the other routes intact after a fullscreen error', async () => {
    signIn()
    mockFavoritesFetch({ failProducts: true, productErrorStatus: 500 })
    renderPage()

    await screen.findByText('Приносим извинения')
    fireEvent.click(screen.getByRole('link', { name: 'На главную' }))

    expect(await screen.findByTestId('home-page')).toBeTruthy()
    expect(screen.queryByText('Приносим извинения')).toBeNull()
  })
})

describe('favorites page — guest', () => {
  it('shows the existing login-required panel and requests no private data', async () => {
    const { fetchMock } = mockFavoritesFetch()
    renderPage()

    expect(await screen.findByText('Войдите в аккаунт, чтобы видеть свои избранные товары.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Войти' })).toBeTruthy()
    expect(favoritesCalls(fetchMock)).toHaveLength(0)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/favorites/filters'))).toBe(false)
  })

  it('opens the existing authentication modal from the login panel', async () => {
    mockFavoritesFetch()
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Войти' }))
    expect(useUIStore.getState().authModalOpen).toBe(true)
  })
})

describe('favorites page — cache isolation', () => {
  it('creates only privately classified cache entries for favorites data', async () => {
    signIn()
    mockFavoritesFetch()
    const client = createTestQueryClient()
    renderPage('/account/favorites', client)
    await screen.findByTestId('favorites-grid')

    const favoritesKeys = client.getQueryCache().getAll()
      .map(query => query.queryKey)
      .filter(key => String(key[0]).startsWith('/api/v1/favorites'))
    expect(favoritesKeys.length).toBeGreaterThan(0)
    // Every favorites entry the page creates is dropped on a session change.
    expect(favoritesKeys.every(key => isPrivateQueryKey(key))).toBe(true)
  })
})
