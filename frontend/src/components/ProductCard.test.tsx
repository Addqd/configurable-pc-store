import { render } from '../test-utils'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { ProductCard } from './ProductCard'
import { CatalogProductCard } from './CatalogProductCard'
import { FavoriteProductCard } from './favorites/FavoriteProductCard'
import { mockProducts } from '../data/mockProducts'
import { useAccountStore } from '../stores/accountStore'
import { notifications } from '../lib/notifications'

vi.mock('react-icons/fi', () => ({ FiShoppingCart: () => <div data-testid="fi-cart" /> }))

const cartBody = {
  id: 1,
  items: [],
  subtotal: '0.00',
  item_count: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  useAccountStore.setState({
    accounts: { '42': { account: { id: '42', email: 'a@example.test', username: 'a', displayName: 'A', avatar: '', createdAt: 0 } } },
    activeAccountId: '42',
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(cartBody), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })))
})

afterEach(() => {
  cleanup()
  notifications.reset()
  vi.unstubAllGlobals()
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
})

describe('ProductCard', () => {
  const product = mockProducts[0]

  function renderCard() {
    return render(<MemoryRouter><ProductCard product={product} /></MemoryRouter>)
  }

  it('renders title, price and image', () => {
    renderCard()
    expect(screen.getByText(product.name)).toBeTruthy()
    expect(screen.getByText(/[\d\s]+ ₽/)).toBeTruthy()
    expect(screen.getByAltText(product.name)).toBeTruthy()
  })

  it('renders compact two-line specs without hiding the four source fields from Product Details', () => {
    renderCard()
    const specs = product.shortSpecs ?? product.specs
    expect(screen.getByText(specs.slice(0, 2).join(' • '))).toBeTruthy()
    expect(screen.getByText(specs.slice(2, 4).join(' • '))).toBeTruthy()
    expect(product.specs).toHaveLength(4)
  })

  it('uses fade-overflow wrappers instead of growing card height with long content', () => {
    const { container } = renderCard()
    expect(container.querySelectorAll('.bg-gradient-to-l').length).toBeGreaterThanOrEqual(3)
  })

  it('has cart action and a link to the details route', () => {
    renderCard()
    expect(screen.getByRole('button', { name: 'Добавить в корзину' })).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe(`/products/${product.slug}`)
  })

  it('leaves the add-to-cart confirmation to the shared hook, exactly once', async () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Добавить в корзину' }))
    await waitFor(() => expect(notifications.getVisible()).toHaveLength(1))
    // The card itself no longer reports anything: no inline error, no second toast.
    expect(notifications.getVisible().map((item) => item.messageKey))
      .toEqual(['notifications.cart.product_added'])
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ProductCard image variant', () => {
  const product = mockProducts[0]
  const hasClass = (node: Element | null | undefined, name: string) =>
    (node?.className ?? '').split(/\s+/).includes(name)

  /** The picture box: the wrapper span that owns the skeleton and the `<img>`. */
  const boxOf = () => {
    const img = screen.getByAltText(product.name)
    return { img, wrap: img.parentElement as HTMLElement }
  }

  it('uses one fixed 96×64 (3:2) thumbnail for every storefront card', () => {
    render(<MemoryRouter><ProductCard product={product} /></MemoryRouter>)
    const { img, wrap } = boxOf()

    for (const node of [wrap, img]) {
      expect(hasClass(node, 'h-16')).toBe(true)
      expect(hasClass(node, 'w-24')).toBe(true)
      // The previous 64×64 storefront box is gone.
      expect(hasClass(node, 'w-16')).toBe(false)
    }
    // The picture keeps its aspect ratio instead of being stretched or cropped.
    expect(hasClass(img, 'object-contain')).toBe(true)
    expect(hasClass(img, 'object-cover')).toBe(false)
    // The wrapper still clips and owns the loading placeholder.
    expect(hasClass(wrap, 'overflow-hidden')).toBe(true)
    expect(wrap.querySelector('[data-slot="skeleton"]')).toBeTruthy()
  })

  it('takes no image-variant prop: the geometry is the component\'s own behaviour', () => {
    // A variant prop would put the box back under a parent's control; the card must
    // render the same box for a prebuilt PC and for a component.
    const prebuilt = render(
      <MemoryRouter>
        <ProductCard product={{ ...product, id: 901, slug: 'prebuilt-x', category: 'Готовые сборки', categorySlug: 'prebuilt' }} />
      </MemoryRouter>,
    )
    const prebuiltImg = prebuilt.container.querySelector('img') as HTMLImageElement
    const prebuiltWrap = prebuiltImg.parentElement as HTMLElement
    expect(hasClass(prebuiltWrap, 'w-24')).toBe(true)
    expect(hasClass(prebuiltWrap, 'w-16')).toBe(false)
    expect(prebuiltWrap.className).not.toMatch(/w-\d+ .*w-\d+/)
    // Exactly one width utility defines the box.
    expect(prebuiltWrap.className.split(/\s+/).filter(name => /^w-/.test(name))).toHaveLength(1)
    prebuilt.unmount()

    const gpu = render(<MemoryRouter><ProductCard product={{ ...product, categorySlug: 'gpu' }} /></MemoryRouter>)
    const gpuImg = gpu.container.querySelector('img') as HTMLImageElement
    expect((gpuImg.parentElement as HTMLElement).className).toBe(prebuiltWrap.className)
    gpu.unmount()
  })

  it('keeps the title, the characteristics, the price and the cart action', () => {
    render(<MemoryRouter><ProductCard product={product} /></MemoryRouter>)
    const specs = product.shortSpecs ?? product.specs

    expect(screen.getByText(product.name)).toBeTruthy()
    expect(screen.getByText(specs.slice(0, 2).join(' • '))).toBeTruthy()
    expect(screen.getByText(/[\d\s]+ ₽/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Добавить в корзину' })).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe(`/products/${product.slug}`)
  })

  it('keeps the thumbnail loading placeholder and the failed-image fallback', () => {
    render(<MemoryRouter><ProductCard product={product} /></MemoryRouter>)
    const { img, wrap } = boxOf()

    expect(wrap.querySelector('[data-slot="skeleton"]')).toBeTruthy()
    fireEvent.load(img)
    expect(wrap.querySelector('[data-slot="skeleton"]')).toBeNull()
    // A failed request ends the placeholder for the 96×64 box too.
    fireEvent.error(img)
    expect(wrap.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(hasClass(wrap, 'w-24')).toBe(true)
  })
})

describe('catalog and favorites cards', () => {
  const product = mockProducts[0]

  it.each([
    ['catalog', () => render(<MemoryRouter><CatalogProductCard product={product} /></MemoryRouter>)],
    ['favorites', () => render(<MemoryRouter><FavoriteProductCard product={product} /></MemoryRouter>)],
  ])('%s card does not report cart errors of its own', async (_name, renderCard) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'boom' }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    })))
    renderCard()
    const addButton = screen.getAllByRole('button')[0]
    fireEvent.click(addButton)
    await waitFor(() => expect(notifications.getVisible()).toHaveLength(1))
    // One shared error notification, and no duplicated inline alert in the card.
    expect(notifications.getVisible()[0].messageKey).toBe('notifications.cart.product_add_failed')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
