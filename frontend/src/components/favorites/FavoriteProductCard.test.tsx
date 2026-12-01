import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { render, createTestQueryClient } from '../../test-utils'
import { FavoriteProductCard } from './FavoriteProductCard'
import type { Product } from '../../data/product'
import { i18n } from '../../i18n'
import { useAccountStore } from '../../stores/accountStore'

const product: Product = {
  id: 41,
  slug: 'test-gpu-41',
  name: 'Gainward RTX 4070 Ghost 12 ГБ',
  price: 59990,
  image: '/placeholder.jpg',
  category: 'Видеокарты',
  type: 'Игровая',
  manufacturer: 'Gainward',
  rating: 4.8,
  reviewCount: 37,
  specs: ['GeForce RTX 4070', '12 ГБ'],
  shortSpecs: ['GeForce RTX 4070', '12 ГБ'],
  addedAt: '2026-01-01',
  onSale: false,
}

function renderCard(value: Product = product) {
  return render(
    <MemoryRouter>
      <FavoriteProductCard product={value} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('FavoriteProductCard', () => {
  it('renders the catalog card content of the product', () => {
    renderCard()
    expect(screen.getByText('Видеокарты')).toBeTruthy()
    expect(screen.getByText('Gainward RTX 4070 Ghost 12 ГБ')).toBeTruthy()
    expect(screen.getByText('GeForce RTX 4070')).toBeTruthy()
    expect(screen.getByText('12 ГБ')).toBeTruthy()
    expect(screen.getByText('4.8')).toBeTruthy()
    expect(screen.getByText('(37)')).toBeTruthy()
    expect(screen.getByText(/59\s?990/)).toBeTruthy()
  })

  it('opens the existing product page from the whole card', () => {
    renderCard()
    const link = screen.getByRole('link', { name: /Gainward RTX 4070 Ghost 12 ГБ/ })
    expect(link.getAttribute('href')).toBe('/products/test-gpu-41')
  })

  it('has no favorite toggle, remove control or badge on the card', () => {
    const { container } = renderCard()
    // The product page owns adding/removing favorites; the card must stay heart-free.
    expect(screen.queryByRole('button', { name: /избранн/i })).toBeNull()
    expect(container.innerHTML).not.toMatch(/heart/i)
    expect(container.querySelectorAll('button')).toHaveLength(1)
    expect(container.querySelector('button')?.getAttribute('aria-pressed')).toBeNull()
  })

  it('adds the product to the server cart from the cart button', async () => {
    useAccountStore.setState({
      activeAccountId: '7',
      accounts: { '7': { account: { id: '7', username: 'qa', email: 'qa@example.com', displayName: 'QA', avatar: '', createdAt: 0 } } },
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input
      return new Response(JSON.stringify({ id: 1, items: [], item_count: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const client = createTestQueryClient()

    render(
      <MemoryRouter>
        <FavoriteProductCard product={product} />
      </MemoryRouter>,
      { client },
    )

    fireEvent.click(screen.getByRole('button', { name: /Добавить в корзину/ }))
    await waitFor(() => expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/cart/products')),
    ).toBe(true))
  })

  it('shows the unrated state instead of a fake rating', () => {
    renderCard({ ...product, rating: 0, reviewCount: 0 })
    expect(screen.getByText('Нет отзывов')).toBeTruthy()
    expect(screen.queryByText('0.0')).toBeNull()
  })
})

describe('FavoriteProductCard localization boundaries', () => {
  // A seeded catalogue product: a Russian name and a Russian reference category.
  const localProduct: Product = {
    ...product,
    id: 3,
    slug: 'gaming-pc-promax',
    name: 'Игровой ПК RTX 4070 SUPER',
    category: 'Готовые сборки',
    specs: ['Core i7-13700KF', '32 ГБ DDR5'],
    shortSpecs: ['i7-13700KF', '32 ГБ DDR5'],
  }

  afterEach(async () => { cleanup(); await act(async () => { await i18n.changeLanguage('ru') }) })

  it('shows the stored Russian name unchanged in English while the category is translated', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    const { container } = renderCard(localProduct)

    // Source-owned text: exactly as stored, no “Gaming PC …” rewriting.
    expect(screen.getByText('Игровой ПК RTX 4070 SUPER')).toBeTruthy()
    expect(container.textContent).not.toContain('Gaming PC RTX')
    // Reference vocabulary: still localized.
    expect(screen.getByText('Prebuilt PCs')).toBeTruthy()
    expect(screen.queryByText('Готовые сборки')).toBeNull()
  })

  it('keeps the original product name in every accessible label and tooltip', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    renderCard(localProduct)

    // Translation keys still wrap the name; only the interpolation is the stored text.
    expect(screen.getByRole('link', { name: 'View details: Игровой ПК RTX 4070 SUPER' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add to cart: Игровой ПК RTX 4070 SUPER' })).toBeTruthy()
    expect(screen.getByText('Игровой ПК RTX 4070 SUPER').getAttribute('title')).toBe('Игровой ПК RTX 4070 SUPER')
  })

  it('does not alter a stored name that contains a technical unit', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    // `catalogDisplay()` translates units, so routing a product name through it would
    // rewrite this stored name into “12 GB”. Favorites must show it verbatim.
    const unitName = 'Gainward RTX 4070 Ghost 12 ГБ'
    const { container } = renderCard({ ...product, name: unitName })

    expect(screen.getByText(unitName)).toBeTruthy()
    expect(container.textContent).not.toContain('12 GB')
    expect(screen.getByText(unitName).getAttribute('title')).toBe(unitName)
    expect(screen.getByRole('link', { name: `View details: ${unitName}` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `Add to cart: ${unitName}` })).toBeTruthy()
  })

  it('does not mutate the product data when the interface language changes', async () => {
    const snapshot = JSON.parse(JSON.stringify(localProduct)) as Product
    await act(async () => { await i18n.changeLanguage('en') })
    renderCard(localProduct)
    await act(async () => { await i18n.changeLanguage('ru') })

    expect(screen.getByText('Игровой ПК RTX 4070 SUPER')).toBeTruthy()
    expect(screen.getByText('Готовые сборки')).toBeTruthy()
    expect(JSON.parse(JSON.stringify(localProduct))).toEqual(snapshot)
  })
})
