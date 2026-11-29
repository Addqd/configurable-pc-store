import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ExpandableText } from './ExpandableText'

/**
 * jsdom has no layout, so the collapsed/expanded decision is exercised against a
 * controlled paragraph height. The component itself still measures the real DOM
 * node (`getBoundingClientRect`) and the real computed line-height.
 */
const LINE_HEIGHT = 20
const COLLAPSED_HEIGHT = LINE_HEIGHT * 3

let textHeight = LINE_HEIGHT
let resizeCallbacks: Array<() => void> = []
let disconnect = vi.fn()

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
    disconnect()
    resizeCallbacks = resizeCallbacks.filter(callback => callback !== this.callback)
  }
}

beforeEach(() => {
  textHeight = LINE_HEIGHT
  resizeCallbacks = []
  disconnect = vi.fn()
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    lineHeight: `${LINE_HEIGHT}px`,
    fontSize: '14px',
  } as CSSStyleDeclaration)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const height = this.tagName === 'P' ? textHeight : 0
    return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON: () => ({}) } as DOMRect
  })
  vi.stubGlobal('ResizeObserver', ControlledResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const setup = (text = 'Длинный текст отзыва', expandLabel = 'Развернуть', collapseLabel = 'Свернуть') => {
  const result = render(
    <ExpandableText text={text} className="text-sm" expandLabel={expandLabel} collapseLabel={collapseLabel} />,
  )
  return result
}

/** The element that carries the three-line clip. */
const clipOf = (paragraph: HTMLElement) => paragraph.parentElement as HTMLElement
const paragraph = () => document.querySelector('p') as HTMLElement
const overlay = () => document.querySelector('span[aria-hidden="true"]') as HTMLElement | null
const control = () => screen.queryByRole('button')

describe('ExpandableText', () => {
  it('shows no control and no blur when the text fits three lines', () => {
    textHeight = COLLAPSED_HEIGHT
    setup()

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
    // No clipping at all: the paragraph is never cut down to the collapsed height.
    expect(clipOf(paragraph()).style.overflow).toBe('')
  })

  it('collapses text longer than three lines and offers the expand control', () => {
    textHeight = COLLAPSED_HEIGHT + 20
    setup()

    const button = control() as HTMLButtonElement
    expect(button).toBeTruthy()
    expect(button.type).toBe('button')
    expect(button.textContent?.trim()).toBe('Развернуть')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBe(paragraph().id)

    expect(clipOf(paragraph()).style.maxHeight).toBe(`${COLLAPSED_HEIGHT}px`)
    expect(clipOf(paragraph()).style.overflow).toBe('hidden')
    expect(overlay()).toBeTruthy()
  })

  it('limits the clip to exactly three line boxes', () => {
    textHeight = COLLAPSED_HEIGHT * 2
    setup()

    // Lines four and beyond are hidden by the clip, not by the paragraph itself.
    expect(clipOf(paragraph()).style.maxHeight).toBe('60px')
    expect(paragraph().style.maxHeight).toBe('')
  })

  it('positions the blur over the third line only, never the first two', () => {
    textHeight = COLLAPSED_HEIGHT + 20
    setup()

    const fade = overlay()!
    // Line three starts after two line boxes and is exactly one line box tall.
    expect(fade.style.top).toBe(`${LINE_HEIGHT * 2}px`)
    expect(fade.style.height).toBe(`${LINE_HEIGHT}px`)
    expect(fade.style.top).not.toBe('0px')
    // Decorative only: it must never intercept a click or a text selection.
    expect(fade.className).toContain('pointer-events-none')
    // Confined to the text's own width, not the surrounding card.
    expect(fade.className).toContain('inset-x-0')
    expect(fade.getAttribute('aria-hidden')).toBe('true')
    expect(fade.style.backdropFilter).toContain('blur')
    expect(fade.style.background).toContain('gradient')
  })

  it('expands to the complete text and collapses back', () => {
    textHeight = COLLAPSED_HEIGHT + 20
    setup()

    fireEvent.click(control()!)

    const expanded = control() as HTMLButtonElement
    expect(expanded.textContent?.trim()).toBe('Свернуть')
    expect(expanded.getAttribute('aria-expanded')).toBe('true')
    // Nothing is blurred or clipped while expanded.
    expect(overlay()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
    expect(paragraph().textContent).toBe('Длинный текст отзыва')

    fireEvent.click(control()!)
    expect((control() as HTMLButtonElement).textContent?.trim()).toBe('Развернуть')
    expect(overlay()).toBeTruthy()
  })

  it('keeps the collapsed text and the expanded text independent per instance', () => {
    textHeight = COLLAPSED_HEIGHT + 20
    render(
      <>
        <ExpandableText text="Первый отзыв" className="text-sm" expandLabel="Развернуть" collapseLabel="Свернуть" />
        <ExpandableText text="Ответ магазина" className="text-sm" expandLabel="Развернуть" collapseLabel="Свернуть" />
      </>,
    )

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(2)

    fireEvent.click(buttons[0])
    expect(buttons[0].textContent?.trim()).toBe('Свернуть')
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true')
    // The second body is untouched by the first one's state.
    expect(buttons[1].textContent?.trim()).toBe('Развернуть')
    expect(buttons[1].getAttribute('aria-expanded')).toBe('false')
  })

  it('re-measures when the width change re-wraps the text', () => {
    textHeight = COLLAPSED_HEIGHT
    setup()
    expect(control()).toBeNull()

    // A narrower container wraps the same text onto more lines.
    textHeight = COLLAPSED_HEIGHT * 2
    act(() => { resizeCallbacks.forEach(report => report()) })

    expect(control()).toBeTruthy()
    expect(overlay()).toBeTruthy()

    // Widening it again removes the control and the decoration.
    textHeight = COLLAPSED_HEIGHT
    act(() => { resizeCallbacks.forEach(report => report()) })

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
  })

  it('re-measures when the text itself changes', () => {
    textHeight = COLLAPSED_HEIGHT
    const { rerender } = setup('Короткий текст')
    expect(control()).toBeNull()

    textHeight = COLLAPSED_HEIGHT * 2
    rerender(<ExpandableText text="Совсем другой, гораздо более длинный текст" className="text-sm" expandLabel="Развернуть" collapseLabel="Свернуть" />)

    expect(control()).toBeTruthy()
  })

  it('disconnects its observer on unmount', () => {
    textHeight = COLLAPSED_HEIGHT + 20
    const { unmount } = setup()
    unmount()
    expect(disconnect).toHaveBeenCalled()
  })
})
