import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render as rtlRender } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HomePage } from '../../pages/HomePage'
import { CartPage } from '../../pages/CartPage'
import { STOREFRONT_MAIN, STOREFRONT_SHELL } from './storefrontLayout'

/**
 * The storefront shell is a contract, not a per-page style: the outer element owns
 * the viewport minimum height, the page has exactly one expanding `main`, and the
 * shared Footer is a sibling of that main in normal document flow. These tests keep
 * the contract from drifting page by page (the defect that put the Footer inside
 * `main` on the home page and pushed it below the viewport elsewhere).
 */
vi.mock('../Header', () => ({ Header: () => <header data-testid="storefront-header" /> }))
vi.mock('../Footer', () => ({ Footer: () => <footer data-testid="storefront-footer" /> }))
vi.mock('../WhyChooseUs', () => ({ WhyChooseUs: () => <div /> }))
vi.mock('../PromotionalBanner', () => ({ PromotionalBanner: () => <div /> }))

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

/** Empty catalog pages and an empty cart: only the page shell matters here. */
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/v1/products') {
      return json({ items: [], total: 0, page: 1, page_size: 6, total_pages: 1 })
    }
    if (url.pathname === '/api/v1/cart') {
      return json({ items: [], item_count: 0, subtotal: '0.00', total: '0.00' })
    }
    return json({ detail: 'Not found' }, 404)
  }))
}

function renderPage(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return rtlRender(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}

beforeEach(() => { stubFetch() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const shellOf = (container: HTMLElement) => container.firstElementChild as HTMLElement

describe('storefront shell', () => {
  it('keeps the footer outside the single expanding main on the home page', async () => {
    const { container, findByTestId } = renderPage(<HomePage />)
    const footer = await findByTestId('storefront-footer')
    const shell = shellOf(container)
    const mains = container.querySelectorAll('main')

    expect(shell.className).toContain(STOREFRONT_SHELL)
    expect(mains).toHaveLength(1)
    expect(mains[0].className).toContain(STOREFRONT_MAIN)
    // The Footer is page chrome, never content of the main region.
    expect(mains[0].contains(footer)).toBe(false)
    expect(footer.parentElement).toBe(shell)
    // Header, main and Footer are the only flow children of the shell.
    expect([...shell.children].map((child) => child.tagName)).toEqual(['HEADER', 'MAIN', 'FOOTER'])
  })

  it('gives the cart the same shell and expanding main, without a footer', async () => {
    const { container } = renderPage(<CartPage />)
    const shell = shellOf(container)
    const mains = container.querySelectorAll('main')

    expect(shell.className).toContain(STOREFRONT_SHELL)
    expect(mains).toHaveLength(1)
    expect(mains[0].className).toContain(STOREFRONT_MAIN)
    // An approved product decision: the cart has no storefront Footer.
    expect(container.querySelector('footer')).toBeNull()
  })

  it('describes one shared shell contract instead of a per-page minimum height', () => {
    // The dynamic viewport unit keeps mobile browser chrome out of the calculation,
    // and the shell is the only element that owns a viewport minimum.
    expect(STOREFRONT_SHELL).toContain('min-h-dvh')
    expect(STOREFRONT_SHELL).toContain('flex-col')
    expect(STOREFRONT_SHELL).not.toContain('min-h-screen')
    expect(STOREFRONT_MAIN).toBe('flex-1')
  })
})
