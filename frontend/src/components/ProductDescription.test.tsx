import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { i18n } from '../i18n'
import { ProductDescription } from './ProductDescription'
import type { EnrichedProduct } from '../data/productDetails'

/**
 * jsdom has no layout, so the collapse decision is exercised against a controlled
 * paragraph height, exactly like the `ExpandableText` suite does. The component
 * still measures the real node and the real computed line-height; only the numbers
 * they report are stated by the test.
 */
const LINE_HEIGHT = 26 // 16px Inter at `leading-relaxed` (1.625)
const FIVE_LINES = LINE_HEIGHT * 5
const SIX_LINES = LINE_HEIGHT * 6

let textHeight = LINE_HEIGHT
let resizeCallbacks: Array<() => void> = []

class ControlledResizeObserver {
  private readonly callback: () => void

  constructor(callback: () => void) {
    this.callback = callback
  }

  observe() {
    resizeCallbacks.push(this.callback)
  }

  unobserve() {}

  disconnect() {
    resizeCallbacks = resizeCallbacks.filter(callback => callback !== this.callback)
  }
}

beforeEach(() => {
  textHeight = LINE_HEIGHT
  resizeCallbacks = []
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    lineHeight: `${LINE_HEIGHT}px`,
    fontSize: '16px',
  } as CSSStyleDeclaration)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    // Only the measured paragraph reports the height this test controls.
    const height = this.tagName === 'P' ? textHeight : 0
    return { x: 0, y: 0, top: 0, left: 0, right: 900, bottom: height, width: 900, height, toJSON: () => ({}) } as DOMRect
  })
  vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

const product = (description: string): EnrichedProduct => ({
  id: 1, name: 'Видеокарта X', category: 'Видеокарты', type: 'Дискретные',
  rating: 0, reviewCount: 0, addedAt: '2026-01-01', manufacturer: 'MSI', specs: [], shortSpecs: [],
  price: 100, image: '/placeholder.jpg', slug: 'gpu-x', article: 'SKU-1', description,
  detailedSpecs: [], reviews: [], gallery: [],
})

const paragraph = () => document.querySelector('section p') as HTMLParagraphElement
const clipOf = () => paragraph().parentElement as HTMLElement
const overlay = () => document.querySelector('section span[aria-hidden="true"]') as HTMLElement | null
const control = () => screen.queryByRole('button')

describe('ProductDescription — text and typography', () => {
  it('renders the stored text as one paragraph, keeping newlines without inventing markup', () => {
    const text = 'Первый абзац.\n\nВторой абзац про <b>жирный</b> текст.'
    render(<ProductDescription product={product(text)} />)

    // The paragraph holds the exact stored string, so React escapes it and the
    // tags stay literal text instead of becoming elements.
    expect(paragraph().textContent).toBe(text)
    expect(paragraph().querySelector('b')).toBeNull()
    expect(document.querySelectorAll('section p')).toHaveLength(1)
  })

  it('uses the 16px Inter body with preserved paragraph breaks', () => {
    render(<ProductDescription product={product('Описание')} />)
    const classes = paragraph().className.split(/\s+/)

    expect(classes).toContain('font-sans')
    expect(classes).toContain('whitespace-pre-wrap')
    expect(classes).toContain('break-words')
    expect(classes).toContain('text-base')
    expect(classes).toContain('leading-relaxed')
    expect(classes).toContain('text-text-secondary')
    // The old 14px body must not survive next to the new one.
    expect(classes).not.toContain('text-sm')
  })

  it('keeps the section heading above the text', () => {
    render(<ProductDescription product={product('Описание')} />)
    // The section keeps its own heading; the description body is not promoted to one.
    const heading = document.querySelector('section h2') as HTMLElement
    expect(heading.textContent).toBe('Описание')
    expect(heading.compareDocumentPosition(paragraph()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('ProductDescription — five-line collapse', () => {
  it.each([
    ['one line', LINE_HEIGHT],
    ['four lines', LINE_HEIGHT * 4],
    ['exactly five lines', FIVE_LINES],
  ])('shows %s completely, with no fade and no control', (_label, height) => {
    textHeight = height
    render(<ProductDescription product={product('Описание товара')} />)

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
    expect(clipOf().style.maxHeight).toBe('')
    expect(clipOf().style.overflow).toBe('')
  })

  it('clips six lines to five visible lines where only the fifth is faded', () => {
    textHeight = SIX_LINES
    render(<ProductDescription product={product('Описание товара')} />)

    // Four lines stay readable, the fifth is visible but faded, the rest is hidden.
    expect(clipOf().style.maxHeight).toBe(`${FIVE_LINES}px`)
    expect(clipOf().style.overflow).toBe('hidden')
    expect(overlay()!.style.top).toBe(`${LINE_HEIGHT * 4}px`)
    expect(overlay()!.style.height).toBe(`${LINE_HEIGHT}px`)
    expect(overlay()!.getAttribute('aria-hidden')).toBe('true')
    expect(overlay()!.className).toContain('pointer-events-none')
  })

  it('centres the control under the description', () => {
    textHeight = SIX_LINES
    render(<ProductDescription product={product('Описание товара')} />)

    const button = control() as HTMLButtonElement
    expect(button.parentElement!.className).toBe('mt-4 flex justify-center')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBe(paragraph().id)
    expect(button.type).toBe('button')
  })

  it('expands to the whole text and collapses back to the preview', () => {
    textHeight = SIX_LINES
    render(<ProductDescription product={product('Полное описание товара')} />)

    fireEvent.click(control()!)

    expect(control()!.getAttribute('aria-expanded')).toBe('true')
    expect(control()!.textContent?.trim()).toBe('Свернуть')
    expect(clipOf().style.maxHeight).toBe('')
    expect(overlay()).toBeNull()
    expect(paragraph().textContent).toBe('Полное описание товара')

    fireEvent.click(control()!)

    expect(control()!.getAttribute('aria-expanded')).toBe('false')
    expect(control()!.textContent?.trim()).toBe('Развернуть')
    expect(clipOf().style.maxHeight).toBe(`${FIVE_LINES}px`)
    expect(overlay()).toBeTruthy()
  })

  it('re-measures when the width changes', () => {
    textHeight = FIVE_LINES
    render(<ProductDescription product={product('Описание товара')} />)
    expect(control()).toBeNull()

    textHeight = SIX_LINES
    act(() => { resizeCallbacks.forEach(report => report()) })
    expect(control()).toBeTruthy()
    expect(clipOf().style.maxHeight).toBe(`${FIVE_LINES}px`)

    textHeight = FIVE_LINES
    act(() => { resizeCallbacks.forEach(report => report()) })
    expect(control()).toBeNull()
    expect(clipOf().style.maxHeight).toBe('')
  })

  it('uses the existing review labels in the active language', async () => {
    textHeight = SIX_LINES
    render(<ProductDescription product={product('Описание товара')} />)
    expect(control()!.textContent?.trim()).toBe('Развернуть')

    await act(async () => { await i18n.changeLanguage('en') })

    expect(control()!.textContent?.trim()).toBe('Expand')
    fireEvent.click(control()!)
    expect(control()!.textContent?.trim()).toBe('Collapse')
  })
})
