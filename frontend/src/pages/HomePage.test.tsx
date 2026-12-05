import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HomePage } from './HomePage'

vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))
vi.mock('../components/WhyChooseUs', () => ({ WhyChooseUs: () => <div /> }))
vi.mock('../components/PromotionalBanner', () => ({ PromotionalBanner: () => <div /> }))

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const product = (id: number, name: string) => ({
  id, slug: `product-${id}`, name, price: '1000.00', short_characteristics: [{ code: 'gpu_model', name: 'Графический процессор', data_type: 'string', editor: 'select', unit: null, sort_order: 0, is_required: false, show_in_short: true, show_in_details: true, value: 'spec', display_value: 'spec', options: [{ option_id: 601, value: 'spec', quantity: 1 }] }], color: null,
  graphics_chip_brand: null, on_sale: false, is_active: true, cover_image_url: '/placeholder.png', images: [],
  average_rating: 4, review_count: 1,
  category: { id: 1, slug: 'gpu', name: 'Видеокарты', sort_order: 0 },
  product_type: { id: 1, category_id: 1, slug: 'type', name: 'Видеокарты' },
  manufacturer: { id: 1, slug: 'maker', name: 'Maker' },
})
const page = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 6, total_pages: 1 })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

type Handler = (category: string | null) => Promise<Response> | Response
function stubFetch(handler: Handler) {
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/v1/products') return handler(url.searchParams.get('category'))
    if (url.pathname === '/api/v1/cart') return json({ items: [], item_count: 0, subtotal: '0.00', total: '0.00' })
    return json({ detail: 'Not found' }, 404)
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return rtlRender(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/']}><HomePage /></MemoryRouter></QueryClientProvider>)
}

beforeEach(() => { window.history.pushState({}, '', '/') })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('home page product sections', () => {
  it('shows a pending section as loading instead of an empty result', async () => {
    const prebuilts = deferred<Response>()
    stubFetch((category) => {
      if (category === 'prebuilt') return prebuilts.promise
      return json(page([product(1, `${category} product`)]))
    })
    setup()

    const sections = await screen.findAllByRole('status')
    expect(sections.some(node => node.textContent === 'Загрузка...')).toBe(true)
    // A successful sibling section is not hidden by the pending one.
    expect(await screen.findByText('gpu product')).toBeTruthy()

    prebuilts.resolve(json(page([product(2, 'prebuilt product')])))
    expect(await screen.findByText('prebuilt product')).toBeTruthy()
    expect(screen.queryAllByRole('status').some(node => node.textContent === 'Загрузка...')).toBe(false)
  })

  it('keeps successful sections visible when another section fails, and retries', async () => {
    let failGpu = true
    const mock = stubFetch((category) => {
      if (category === 'gpu' && failGpu) return json({ detail: 'boom' }, 500)
      if (category === 'gpu') return json(page([product(3, 'gpu recovered')]))
      return json(page([product(1, `${category} product`)]))
    })
    setup()

    const alert = await screen.findByRole('alert', {}, { timeout: 4000 })
    expect(alert.textContent).toContain('Не удалось загрузить')
    expect(screen.getByText('cpu product')).toBeTruthy()
    expect(screen.getByText('mobo product')).toBeTruthy()

    failGpu = false
    const retry = within(alert).getByRole('button', { name: 'Повторить' })
    retry.click()

    expect(await screen.findByText('gpu recovered')).toBeTruthy()
    await waitFor(() => expect(mock.mock.calls.filter(([url]) => String(url).includes('category=gpu')).length).toBe(2))
  })

  it('distinguishes an empty successful catalogue from a pending request', async () => {
    stubFetch(() => json(page([])))
    setup()
    const empty = await screen.findAllByText('Пока нет товаров')
    expect(empty).toHaveLength(4)
  })

  /** Sections are identified by their own catalogue link, never by translated text. */
  const sectionOf = (href: string) => {
    const link = [...document.querySelectorAll('a')].find(node => node.getAttribute('href') === href)
    return link?.closest('section') as HTMLElement
  }
  const imageBoxOf = (href: string) => {
    const img = sectionOf(href).querySelector('img') as HTMLImageElement
    return img.parentElement as HTMLElement
  }
  const hasClass = (node: HTMLElement, name: string) => node.className.split(/\s+/).includes(name)
  const CATEGORY_LINKS = [
    '/catalog?category=prebuilt',
    '/catalog?category=gpu',
    '/catalog?category=cpu',
    '/catalog?category=mobo',
  ]

  it('gives every homepage section the same 96×64 storefront thumbnail', async () => {
    stubFetch((category) => json(page([product(1, `${category} product`)])))
    setup()
    await screen.findByText('prebuilt product')

    const boxes = CATEGORY_LINKS.map(imageBoxOf)
    for (const box of boxes) {
      // Width and height are stated by the card itself; no section chooses a ratio.
      expect(hasClass(box, 'h-16')).toBe(true)
      expect(hasClass(box, 'w-24')).toBe(true)
      // The previous 64×64 storefront box is no longer used anywhere.
      expect(hasClass(box, 'w-16')).toBe(false)
    }
    // One identical geometry for all four categories.
    expect(new Set(boxes.map(box => box.className)).size).toBe(1)
  })

  it('uses the same 96×64 thumbnail placeholder in every pending section', async () => {
    stubFetch(() => new Promise<Response>(() => {}))
    setup()

    const skeletons = await screen.findAllByTestId('product-section-skeleton')
    expect(skeletons).toHaveLength(4)
    for (const skeleton of skeletons) {
      const placeholders = [...skeleton.querySelectorAll('[data-slot="skeleton"]')]
        .filter(node => hasClass(node as HTMLElement, 'h-16'))
      expect(placeholders.length).toBeGreaterThan(0)
      for (const placeholder of placeholders) {
        expect(hasClass(placeholder as HTMLElement, 'w-24')).toBe(true)
        expect(hasClass(placeholder as HTMLElement, 'w-16')).toBe(false)
      }
    }
  })

  it('keeps a section pending while its own request is open', async () => {
    const prebuilts = deferred<Response>()
    stubFetch((category) => {
      if (category === 'prebuilt') return prebuilts.promise
      return json(page([product(1, `${category} product`)]))
    })
    setup()

    await screen.findByText('gpu product')
    await screen.findByText('cpu product')
    await screen.findByText('mobo product')
    const skeletons = screen.getAllByTestId('product-section-skeleton')
    expect(skeletons).toHaveLength(1)
    const placeholder = skeletons[0].querySelector('[data-slot="skeleton"]') as HTMLElement
    expect(hasClass(placeholder, 'h-16')).toBe(true)
    expect(hasClass(placeholder, 'w-24')).toBe(true)

    prebuilts.resolve(json(page([product(2, 'prebuilt product')])))
    expect(await screen.findByText('prebuilt product')).toBeTruthy()
  })
})
