import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { render } from '../test-utils'
import { i18n } from '../i18n'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { SimilarProducts } from './SimilarProducts'

const PRODUCT_ID = 1

/** One `ProductSummaryOut` row as the endpoint returns it. */
function similarProduct(id: number, name = `Видеокарта ${id}`) {
  return {
    id,
    slug: `similar-${id}`,
    name,
    price: `${50000 + id}.00`,
    short_characteristics: [],
    color: null,
    graphics_chip_brand: null,
    on_sale: false,
    is_active: true,
    cover_image_url: '/placeholder.jpg',
    images: [],
    average_rating: 4.5,
    review_count: 12,
    category: { id: 2, slug: 'gpu', name: 'Видеокарты', sort_order: 2 },
    product_type: { id: 3, category_id: 2, slug: 'gaming', name: 'Игровая' },
    manufacturer: { id: 4, slug: 'msi', name: 'MSI' },
  }
}

const products = (count: number) => Array.from({ length: count }, (_, index) => similarProduct(index + 10))

interface SimilarServer {
  items: ReturnType<typeof similarProduct>[]
  status?: number
  /** Never resolve, so the section stays in its loading state. */
  hold?: boolean
  requests: string[]
}

function stubSimilar(server: SimilarServer) {
  const mock = vi.fn(async (url: string) => {
    const parsed = new URL(String(url), 'http://localhost')
    if (parsed.pathname === '/api/v1/products/1/similar') {
      server.requests.push(parsed.pathname)
      if (server.hold) return new Promise<Response>(() => {})
      if (server.status && server.status >= 400) {
        return new Response(JSON.stringify({ detail: 'boom' }), { status: server.status, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(server.items), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (parsed.pathname === '/api/v1/cart/products') {
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{location.pathname}</span>
}

const setup = () => render(
  <MemoryRouter initialEntries={['/products/anchor']}>
    <Routes>
      <Route path="/products/anchor" element={<><SimilarProducts productId={PRODUCT_ID} /><LocationProbe /></>} />
      <Route path="/products/:slug" element={<LocationProbe />} />
    </Routes>
  </MemoryRouter>,
)

/** The section, located by its heading in either language. */
const section = (): HTMLElement => {
  const found = Array.from(document.querySelectorAll('section'))
    .find(node => /Похожие товары|Similar products/.test(node.querySelector('h2')?.textContent ?? ''))
  if (!found) throw new Error('similar products section missing')
  return found as HTMLElement
}
const view = () => within(section())
const position = () => section().querySelector<HTMLElement>('[data-similar-index]')?.dataset.similarIndex
const previous = () => screen.queryByRole('button', { name: 'Предыдущие товары' })
const next = () => screen.queryByRole('button', { name: 'Следующие товары' })

beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useUIStore.setState({ authModalOpen: false })
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('similar products carousel', () => {
  it('lists at most ten products and lets a desktop viewport show four cards', async () => {
    stubSimilar({ items: products(14), requests: [] })
    setup()

    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(10))
    const cards = view().getAllByRole('article')
    // The four-column track is a per-card width, so exactly four fit the desktop view.
    expect(cards[0].parentElement?.className).toContain('lg:w-[calc((100%-2.25rem)/4)]')
    expect(view().getAllByText(/₽/)).toHaveLength(10)
    expect(view().getByText(/50\s*010/)).toBeTruthy()
    expect(view().getAllByText('(12)')).toHaveLength(10)
  })

  it('hides the arrows at the ends and never moves more than one card per click', async () => {
    stubSimilar({ items: products(8), requests: [] })
    setup()

    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(8))
    // First position: no way back.
    expect(previous()).toBeNull()
    expect(next()).toBeTruthy()
    expect(position()).toBe('0')

    fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('1'))
    expect(previous()).toBeTruthy()

    fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('2'))
    fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('3'))
    fireEvent.click(next()!)
    // Four cards of eight: index 4 is the last position.
    await waitFor(() => expect(position()).toBe('4'))
    await waitFor(() => expect(next()).toBeNull())
    expect(previous()).toBeTruthy()

    fireEvent.click(previous()!)
    await waitFor(() => expect(position()).toBe('3'))
    expect(next()).toBeTruthy()
  })

  it('hides both arrows when every product already fits', async () => {
    stubSimilar({ items: products(4), requests: [] })
    setup()

    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(4))
    expect(previous()).toBeNull()
    expect(next()).toBeNull()
    expect(position()).toBe('0')
  })

  it('advances exactly one card per click and ignores mouse dragging', async () => {
    stubSimilar({ items: products(8), requests: [] })
    setup()
    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(8))

    const track = section().querySelector('[data-similar-index]') as HTMLElement
    // A mouse dragged across the cards is not a navigation gesture.
    fireEvent.pointerDown(track, { clientX: 500, clientY: 100, button: 0, pointerId: 1 })
    fireEvent.pointerMove(track, { clientX: 460, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(track, { clientX: 300, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(track, { clientX: 300, clientY: 100, pointerId: 1 })
    expect(position()).toBe('0')
    expect(track.className).not.toContain('cursor-grab')

    // Only the arrow moves the track, and it moves by one card.
    fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('1'))
  })

  it('ignores a horizontal wheel gesture', async () => {
    stubSimilar({ items: products(8), requests: [] })
    setup()
    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(8))

    const track = section().querySelector('[data-similar-index]') as HTMLElement
    fireEvent.wheel(track, { deltaX: 240, deltaY: 2 })
    fireEvent.wheel(track, { deltaX: 240, deltaY: 2 })
    expect(position()).toBe('0')

    fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('1'))
    fireEvent.wheel(track, { deltaX: -240, deltaY: 2 })
    expect(position()).toBe('1')
  })

  it('keeps symmetrical reserved control areas around the track', async () => {
    stubSimilar({ items: products(8), requests: [] })
    setup()
    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(8))

    const row = () => section().querySelector('.items-stretch') as HTMLElement
    const [left, , right] = Array.from(row().children) as HTMLElement[]
    // The hidden arrow leaves a placeholder of exactly the arrow's box, so the
    // track never shifts when an arrow appears or disappears.
    expect(left.querySelector('[aria-hidden="true"]')?.className).toContain('h-11 w-11')
    expect((next()!.parentElement as HTMLElement).className).toBe('p-1.5')
    expect(right.querySelector('.h-11.w-11')).toBeNull()

    for (let step = 0; step < 4; step += 1) fireEvent.click(next()!)
    await waitFor(() => expect(position()).toBe('4'))
    expect(next()).toBeNull()

    const mirror = Array.from(row().children) as HTMLElement[]
    expect(mirror[2].querySelector('.h-11.w-11')?.getAttribute('aria-hidden')).toBe('true')
    expect((previous()!.parentElement as HTMLElement).className).toBe('p-1.5')
  })

  it('keeps card navigation and the cart action working', async () => {
    stubSimilar({ items: products(6), requests: [] })
    setup()
    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(6))

    expect(view().getAllByRole('link')[1].getAttribute('href')).toBe('/products/similar-11')
    // A guest cart action goes through the existing server-cart workflow.
    fireEvent.click(view().getByRole('button', { name: 'Добавить в корзину: Видеокарта 11' }))
    expect(useUIStore.getState().authModalOpen).toBe(true)
  })

  it('shows a scoped skeleton while loading and a retry state on failure', async () => {
    stubSimilar({ items: products(6), requests: [], hold: true })
    setup()
    expect(await screen.findByTestId('similar-products-skeleton')).toBeTruthy()

    cleanup()
    stubSimilar({ items: products(6), requests: [], status: 500 })
    setup()
    expect(await view().findByRole('alert')).toBeTruthy()
    expect(view().getByRole('button', { name: 'Повторить' })).toBeTruthy()
  })

  it('omits the section when there are no recommendations', async () => {
    stubSimilar({ items: [], requests: [] })
    setup()

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Похожие товары' })).toBeNull())
    expect(screen.getByTestId('location').textContent).toBe('/products/anchor')
  })

  it('renders its localized heading and accessible arrow names in English', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    stubSimilar({ items: products(8), requests: [] })
    setup()

    expect(await screen.findByRole('heading', { name: 'Similar products' })).toBeTruthy()
    await waitFor(() => expect(view().getAllByRole('article')).toHaveLength(8))
    expect(screen.getByRole('button', { name: 'Next products' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Previous products' })).toBeNull()
  })
})
