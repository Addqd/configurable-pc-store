import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { render, createTestQueryClient } from '../../test-utils'
import { FavoriteProductCard } from './FavoriteProductCard'
import type { Product } from '../../data/product'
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
