import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ExpandableText } from './ExpandableText'

/**
 * jsdom has no layout, so the collapsed/expanded decision is exercised against a
 * controlled paragraph height. The component itself still measures the real DOM
 * node (`getBoundingClientRect`) and the real computed line-height.
 */
const LINE_HEIGHT = 20
/** Up to three lines fit without any control: a review needs a fourth one. */
const TWO_LINES = LINE_HEIGHT * 2
const THREE_LINES = LINE_HEIGHT * 3
/** The first height that earns a control, and the collapsed region: three boxes, the third faded. */
const FOUR_LINES = LINE_HEIGHT * 4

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

/** The product-description window: 4 readable lines, 5 visible, 5 as the threshold. */
const setupDescription = (text = 'Описание товара') => render(
  <ExpandableText
    text={text}
    className="text-base"
    expandLabel="Развернуть"
    collapseLabel="Свернуть"
    controlClassName="mt-4 flex justify-center"
    previewLines={4}
    collapsedLines={5}
    expandThresholdLines={5}
  />,
)

/** The element that carries the three-line clip. */
const clipOf = (paragraph: HTMLElement) => paragraph.parentElement as HTMLElement
const paragraph = () => document.querySelector('p') as HTMLElement
const overlay = () => document.querySelector('span[aria-hidden="true"]') as HTMLElement | null
const control = () => screen.queryByRole('button')

describe('ExpandableText', () => {
  it.each([
    ['a single line', LINE_HEIGHT],
    ['exactly two lines', TWO_LINES],
    ['exactly three lines', THREE_LINES],
  ])('shows %s in full, with no control and no blur', (_label, height) => {
    textHeight = height
    setup()

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
    // No clipping at all: the paragraph keeps its natural height.
    expect(clipOf(paragraph()).style.overflow).toBe('')
  })

  it('collapses an exactly four-line text and offers the expand control', () => {
    textHeight = FOUR_LINES
    setup()

    const button = control() as HTMLButtonElement
    expect(button).toBeTruthy()
    expect(button.type).toBe('button')
    expect(button.textContent?.trim()).toBe('Развернуть')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBe(paragraph().id)

    // The clip keeps the three readable line boxes: two clear, the third faded.
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${THREE_LINES}px`)
    expect(clipOf(paragraph()).style.overflow).toBe('hidden')
    expect(overlay()).toBeTruthy()
  })

  it('clips text longer than three lines to the same three line boxes', () => {
    // Five lines: the threshold is three, the clip remains three.
    textHeight = LINE_HEIGHT * 5
    setup()

    expect(clipOf(paragraph()).style.maxHeight).toBe('60px')
    expect(paragraph().style.maxHeight).toBe('')
    expect(control()).toBeTruthy()
  })

  it('positions the blur over the third line only, never the first two', () => {
    textHeight = FOUR_LINES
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

  it('fades into the default surface unless the caller declares its own background', () => {
    // The endpoint is the colour behind the text: `--color-surface` by default, or
    // the value a caller sets through `--expandable-text-fade-background` (the store
    // reply panel is surface-3). No caller loses the previous appearance.
    textHeight = FOUR_LINES
    setup()

    expect(overlay()!.style.background).toContain(
      'var(--expandable-text-fade-background, var(--color-surface))',
    )
  })

  it('positions the blur from the measured text origin, not from the wrapper top', () => {
    // Any spacing above the paragraph (a margin on it, padding on the box) moves
    // the text down; the blur has to move with the text, not stay at 2 lines.
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(4)
    textHeight = FOUR_LINES
    setup()

    expect(overlay()!.style.top).toBe(`${4 + LINE_HEIGHT * 2}px`)
  })

  it('expands to the complete text and collapses back to the exact preview', () => {
    textHeight = FOUR_LINES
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
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${THREE_LINES}px`)
    expect(overlay()!.style.top).toBe(`${LINE_HEIGHT * 2}px`)
  })

  it('keeps the collapsed text and the expanded text independent per instance', () => {
    textHeight = FOUR_LINES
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

    // Expanding the reply leaves the review's own state alone as well.
    fireEvent.click(buttons[1])
    fireEvent.click(buttons[0])
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false')
    expect(buttons[1].getAttribute('aria-expanded')).toBe('true')
  })

  it('re-measures when a width change re-wraps a three-line text onto a fourth line', () => {
    textHeight = THREE_LINES
    setup()
    expect(control()).toBeNull()

    // A narrower container wraps the same text onto a fourth line.
    textHeight = FOUR_LINES
    act(() => { resizeCallbacks.forEach(report => report()) })

    expect(control()).toBeTruthy()
    expect(overlay()).toBeTruthy()
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${THREE_LINES}px`)

    // Widening it again removes the control and the decoration.
    textHeight = THREE_LINES
    act(() => { resizeCallbacks.forEach(report => report()) })

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
  })

  it('re-measures when the text itself changes', () => {
    textHeight = THREE_LINES
    const { rerender } = setup('Короткий текст')
    expect(control()).toBeNull()

    textHeight = FOUR_LINES
    rerender(<ExpandableText text="Совсем другой, гораздо более длинный текст" className="text-sm" expandLabel="Развернуть" collapseLabel="Свернуть" />)

    expect(control()).toBeTruthy()
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${THREE_LINES}px`)
  })

  it('disconnects its observer on unmount', () => {
    textHeight = FOUR_LINES
    const { unmount } = setup()
    unmount()
    expect(disconnect).toHaveBeenCalled()
  })
})

describe('ExpandableText — configurable preview window', () => {
  it('keeps the review geometry when no window is configured', () => {
    // The default is what the review bodies rely on: 2 readable lines, 3 visible,
    // and a control only once a fourth line exists.
    textHeight = FOUR_LINES
    setup()

    expect(clipOf(paragraph()).style.maxHeight).toBe(`${LINE_HEIGHT * 3}px`)
    expect(overlay()!.style.top).toBe(`${LINE_HEIGHT * 2}px`)
    expect(overlay()!.style.height).toBe(`${LINE_HEIGHT}px`)
  })

  it.each([
    ['a single line', LINE_HEIGHT],
    ['four lines', LINE_HEIGHT * 4],
    ['exactly five lines', LINE_HEIGHT * 5],
  ])('shows %s in full, with no control and no blur', (_label, height) => {
    textHeight = height
    setupDescription()

    expect(control()).toBeNull()
    expect(overlay()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
    expect(clipOf(paragraph()).style.overflow).toBe('')
  })

  it('collapses a six-line text to five visible lines and expands it again', () => {
    textHeight = LINE_HEIGHT * 6
    setupDescription()

    const button = control() as HTMLButtonElement
    expect(button).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    // Five visible line boxes, of which the fifth is the faded one.
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${LINE_HEIGHT * 5}px`)
    expect(overlay()!.style.top).toBe(`${LINE_HEIGHT * 4}px`)
    expect(overlay()!.style.height).toBe(`${LINE_HEIGHT}px`)
    // The control sits in the caller's wrapper, not on the measured paragraph.
    expect(button.parentElement!.className).toBe('mt-4 flex justify-center')

    fireEvent.click(button)
    expect((control() as HTMLButtonElement).getAttribute('aria-expanded')).toBe('true')
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
    expect(overlay()).toBeNull()

    fireEvent.click(control()!)
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${LINE_HEIGHT * 5}px`)
    expect(overlay()).toBeTruthy()
  })

  it('re-measures a width change against the configured threshold', () => {
    textHeight = LINE_HEIGHT * 5
    setupDescription()
    expect(control()).toBeNull()

    // One more rendered line crosses the threshold.
    textHeight = LINE_HEIGHT * 6
    act(() => { resizeCallbacks.forEach(report => report()) })
    expect(control()).toBeTruthy()
    expect(clipOf(paragraph()).style.maxHeight).toBe(`${LINE_HEIGHT * 5}px`)

    textHeight = LINE_HEIGHT * 5
    act(() => { resizeCallbacks.forEach(report => report()) })
    expect(control()).toBeNull()
    expect(clipOf(paragraph()).style.maxHeight).toBe('')
  })

  it('does not change the review window when a description instance is on screen', () => {
    textHeight = FOUR_LINES
    render(
      <>
        <ExpandableText text="Отзыв" className="text-sm" expandLabel="Развернуть" collapseLabel="Свернуть" />
        <ExpandableText
          text="Описание"
          className="text-base"
          expandLabel="Развернуть"
          collapseLabel="Свернуть"
          previewLines={4}
          collapsedLines={5}
          expandThresholdLines={5}
        />
      </>,
    )

    // A four-line review collapses while a description of the same height does not.
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(1)
    const reviewParagraph = screen.getByText('Отзыв')
    expect((reviewParagraph.parentElement as HTMLElement).style.maxHeight).toBe(`${LINE_HEIGHT * 3}px`)
    const descriptionParagraph = screen.getByText('Описание')
    expect((descriptionParagraph.parentElement as HTMLElement).style.maxHeight).toBe('')
  })
})
