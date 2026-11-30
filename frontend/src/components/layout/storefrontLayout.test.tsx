import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { StorefrontLayout } from './StorefrontLayout'

/**
 * Structural contract of the shared storefront shell: one Header, one semantic
 * expanding `main`, the shared Footer as its sibling (unless the page opts out) and
 * page overlays outside `main`.
 *
 * JSDOM has no layout engine, so these assertions say nothing about rendered
 * heights or about how much space the Footer footprint actually takes. Header/Main/
 * Footer geometry is measured in a real browser (`frontend_eval` + screenshots) for
 * every storefront route; a class-name assertion here is not that evidence.
 */
vi.mock('../Header', () => ({ Header: () => <div data-testid="storefront-header" /> }))
vi.mock('../Footer', () => ({ Footer: () => <div data-testid="storefront-footer" /> }))

const renderLayout = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>)

afterEach(() => { cleanup() })

describe('StorefrontLayout', () => {
  it('renders exactly one header and one semantic main, with the footer outside main', () => {
    const { container } = renderLayout(
      <StorefrontLayout mainClassName="pt-24 px-4">
        <p>content</p>
      </StorefrontLayout>,
    )

    expect(container.querySelectorAll('header')).toHaveLength(0) // the mocked Header is a div
    expect(container.querySelectorAll('[data-testid="storefront-header"]')).toHaveLength(1)
    const mains = container.querySelectorAll('main')
    expect(mains).toHaveLength(1)
    expect(mains[0].textContent).toBe('content')
    expect(mains[0].className).toContain('flex-1')
    expect(mains[0].className).toContain('pt-24 px-4')

    const footer = container.querySelector('[data-testid="storefront-footer"]')
    expect(footer).toBeTruthy()
    expect(mains[0].contains(footer)).toBe(false)
    expect(footer?.parentElement).toBe(container.firstElementChild)
    // Shell children: header, main, footer — in that order.
    expect([...container.firstElementChild!.children].map((child) => child.tagName))
      .toEqual(['DIV', 'MAIN', 'DIV'])
  })

  it('omits the footer when a page asks for no footer (the cart)', () => {
    const { container } = renderLayout(
      <StorefrontLayout showFooter={false}>
        <p>cart</p>
      </StorefrontLayout>,
    )

    expect(container.querySelector('main')).toBeTruthy()
    expect(container.querySelector('[data-testid="storefront-footer"]')).toBeNull()
  })

  it('renders an empty main without inventing content', () => {
    const { container } = renderLayout(<StorefrontLayout>{null}</StorefrontLayout>)
    const main = container.querySelector('main')

    expect(main).toBeTruthy()
    expect(main!.childNodes).toHaveLength(0)
    expect(container.querySelector('[data-testid="storefront-footer"]')).toBeTruthy()
  })

  it('keeps page overlays outside main', () => {
    const { container } = renderLayout(
      <StorefrontLayout overlays={<div data-testid="page-overlay" />}>
        <p>catalog</p>
      </StorefrontLayout>,
    )
    const main = container.querySelector('main')!

    expect(main.contains(container.querySelector('[data-testid="page-overlay"]'))).toBe(false)
    expect(container.querySelector('[data-testid="page-overlay"]')?.parentElement)
      .toBe(container.firstElementChild)
  })

  it('owns the viewport-height flex column, not the page content', () => {
    const { container } = renderLayout(<StorefrontLayout><p>home</p></StorefrontLayout>)
    const shell = container.firstElementChild as HTMLElement

    expect(shell.className).toContain('min-h-dvh')
    expect(shell.className).toContain('flex-col')
    // No competing page minimum height, and no nested viewport requirement.
    expect(container.querySelectorAll('.min-h-dvh, .min-h-screen, .min-h-svh')).toHaveLength(1)
  })
})
