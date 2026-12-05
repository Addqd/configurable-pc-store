import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { render, createTestQueryClient } from '../../test-utils'
import { FavoriteProductCard } from './FavoriteProductCard'
import { CATALOG_CARD_XL } from '../catalogCardGeometry'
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

describe('FavoriteProductCard catalog parity', () => {
  const classesOf = (node: Element | null | undefined) => (node?.getAttribute('class') ?? '').split(/\s+/)
  const articleOf = (container: HTMLElement) => container.querySelector('article') as HTMLElement
  const mediaOf = (card: HTMLElement) => card.children[1] as HTMLElement
  const frameOf = (card: HTMLElement) => mediaOf(card).querySelector(':scope > span')
  const imageOf = (card: HTMLElement) => mediaOf(card).querySelector('img') as HTMLImageElement

  it('carries exactly the catalog card XL geometry', () => {
    const { container } = renderCard()
    const card = articleOf(container)
    const content = card.children[2] as HTMLElement
    const group = [...content.children].find(node => classesOf(node).includes('justify-between')) as HTMLElement
    // The shared map values are whole class lists; every token of them must be present.
    const hasGeometry = (node: Element | null, mapValue: string) =>
      mapValue.split(/\s+/).every(token => classesOf(node).includes(token))

    // Content column, title, characteristics, rating, price and cart action all read
    // the shared map, so favorites cannot drift from the catalog at six columns.
    expect(hasGeometry(content, CATALOG_CARD_XL.padding)).toBe(true)
    expect(hasGeometry(group, CATALOG_CARD_XL.reservedBlock)).toBe(true)
    expect(hasGeometry(group.children[0], CATALOG_CARD_XL.title)).toBe(true)
    expect(hasGeometry(group.children[1], CATALOG_CARD_XL.characteristics)).toBe(true)
    expect(hasGeometry(group.children[2], CATALOG_CARD_XL.rating)).toBe(true)
    const price = [...content.querySelectorAll('p')].find(node => classesOf(node).includes('font-bold')) as HTMLElement
    expect(hasGeometry(price, CATALOG_CARD_XL.price)).toBe(true)
    const button = content.querySelector('button') as HTMLElement
    expect(hasGeometry(button, CATALOG_CARD_XL.cartButton)).toBe(true)
    expect(hasGeometry(button.querySelector('svg'), CATALOG_CARD_XL.cartIcon)).toBe(true)
    // The base geometry stays, so nothing below `xl` grows.
    expect(classesOf(content)).toContain('p-2.5')
    expect(classesOf(button)).toContain('h-8')
  })

  it('keeps the 4:3 picture for a component product', () => {
    const { container } = renderCard()
    const card = articleOf(container)

    expect(classesOf(mediaOf(card))).toContain('aspect-[4/3]')
    // No nested frame: the picture itself is padded inside the slot.
    expect(frameOf(card)).toBeNull()
    const image = imageOf(card)
    expect(classesOf(image)).toContain('object-contain')
    expect(classesOf(image)).toContain('p-2')
    expect(classesOf(image)).toContain('xl:p-[9.43px]')
  })

  it('presents a prebuilt product in a real 3:2 frame inside the same slot', () => {
    const { container } = renderCard({ ...product, categorySlug: 'prebuilt', category: 'Prebuilt PCs' })
    const card = articleOf(container)
    const media = mediaOf(card)
    const frame = frameOf(card) as HTMLElement

    // The slot keeps the 4:3 height that aligns mixed rows…
    expect(classesOf(media)).toContain('aspect-[4/3]')
    // …and the picture sits in a nested 3:2 frame that states its real ratio.
    expect(frame).toBeTruthy()
    expect(classesOf(frame)).toContain('aspect-[3/2]')
    expect(classesOf(frame)).toContain('w-full')
    const image = imageOf(card)
    expect(frame.contains(image)).toBe(true)
    // Fills its own frame without stretching, cropping or object-cover.
    expect(classesOf(image)).toContain('h-full')
    expect(classesOf(image)).toContain('w-full')
    expect(classesOf(image)).toContain('object-contain')
    expect(classesOf(image)).not.toContain('object-cover')
    expect(classesOf(image)).not.toContain('p-2')
  })

  it('classifies a slug-less fixture by the stored prebuilt category', () => {
    // Compatibility path for mock/saved objects that predate `categorySlug`.
    const { container } = renderCard({ ...product, categorySlug: undefined, category: 'Готовые сборки' })
    expect(frameOf(articleOf(container))).toBeTruthy()

    // A marketing-looking name in an ordinary category never becomes prebuilt.
    const gpu = renderCard({ ...product, categorySlug: undefined, category: 'Видеокарты', name: 'Gaming PC RTX 4070' })
    expect(frameOf(articleOf(gpu.container))).toBeNull()
  })

  it('keeps the media loading placeholder and the price/cart alignment', () => {
    const { container } = renderCard({ ...product, categorySlug: 'prebuilt', category: 'Prebuilt PCs' })
    const card = articleOf(container)
    const content = card.children[2] as HTMLElement

    // The placeholder still covers the media slot until the picture paints.
    expect(mediaOf(card).querySelector('[data-slot="skeleton"]')).toBeTruthy()
    const price = [...content.querySelectorAll('p')].find(node => classesOf(node).includes('font-bold')) as HTMLElement
    const button = content.querySelector('button') as HTMLElement
    expect(classesOf(price)).toContain('whitespace-nowrap')
    expect(classesOf(button)).toContain('w-full')
    // The button stays above the stretched details link.
    expect(classesOf(button)).toContain('z-20')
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
