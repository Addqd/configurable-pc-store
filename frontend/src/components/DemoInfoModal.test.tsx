import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DemoInfoModal } from './DemoInfoModal'
import i18n from '../i18n'

vi.mock('react-icons/fi', () => ({ FiX: () => <div data-testid="fi-x" /> }))

const PARAGRAPH_KEYS = ['p1', 'p2', 'p4', 'p5'] as const
const dialog = () => screen.queryByRole('dialog')
const closeControl = () => screen.getByRole('button', { name: i18n.t('demo_info.close') })
const confirmControl = () => screen.getByRole('button', { name: i18n.t('demo_info.confirm') })
const heading = () => dialog()?.querySelector('h2')

/** The six paragraph texts in render order, taken from the dialog's scroll body. */
const paragraphTexts = () =>
  [...(dialog()?.querySelectorAll('.pc-demo-modal__body p') ?? [])].map((node) => node.textContent)

/** The two emphasised passages, exactly as the dialog renders them. */
const strongTexts = () =>
  [...(dialog()?.querySelectorAll('.pc-demo-modal__body strong') ?? [])].map((node) => node.textContent)

/** Controlled host: the modal is driven by an open flag, exactly like the footer. */
function ModalHost({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>открыть снова</button>
      <DemoInfoModal open={open} onClose={() => setOpen(false)} />
    </>
  )
}

describe('DemoInfoModal', () => {
  beforeEach(() => {
    cleanup()
    document.body.style.overflow = ''
    document.documentElement.style.scrollbarGutter = ''
  })
  afterEach(async () => {
    cleanup()
    document.body.style.overflow = ''
    document.documentElement.style.scrollbarGutter = ''
    await act(async () => { await i18n.changeLanguage('ru') })
  })

  it('renders nothing while it is closed', () => {
    render(<DemoInfoModal open={false} onClose={() => {}} />)
    expect(dialog()).toBeNull()
  })

  it('uses the fixed heading instead of any clicked entry', () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    expect(heading()?.textContent).toBe('О демонстрационном проекте')
  })

  it('renders the six approved paragraphs in order', () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    const expected = [
      i18n.t('demo_info.p1'),
      i18n.t('demo_info.p2'),
      `${i18n.t('demo_info.p3_bold')} ${i18n.t('demo_info.p3_rest')}`,
      i18n.t('demo_info.p4'),
      i18n.t('demo_info.p5'),
      `${i18n.t('demo_info.p6_bold')}${i18n.t('demo_info.p6_rest')}`,
    ]
    expect(paragraphTexts()).toEqual(expected)
    // Every plain paragraph is a single text node, so the copy is not split up.
    for (const key of PARAGRAPH_KEYS) expect(screen.getByText(i18n.t(`demo_info.${key}`))).toBeTruthy()
  })

  it('marks exactly the two approved passages as emphasis, without injecting HTML', () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    expect(strongTexts()).toEqual([
      'Проект не ведёт коммерческую деятельность, не приносит дохода и не получает прибыли.',
      'Проект полностью независим',
    ])
    expect(dialog()?.querySelectorAll('strong')).toHaveLength(2)
  })

  it('exposes the accessible dialog contract', () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    const element = screen.getByRole('dialog')
    expect(element.getAttribute('aria-modal')).toBe('true')
    expect(element.getAttribute('aria-labelledby')).toBe(heading()?.id)
    expect(closeControl()).toBeTruthy()
    expect(confirmControl()).toBeTruthy()
  })

  it('keeps the body as the only scroll region and the controls outside it', () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    const body = dialog()?.querySelector('.pc-demo-modal__body') as HTMLElement
    expect(body.className).toContain('overflow-y-auto')
    expect(body.className).toContain('overscroll-contain')
    expect(body.className).toContain('[scrollbar-gutter:stable]')
    // The heading and both controls live outside the scrolling text.
    expect(body.contains(heading() as HTMLElement)).toBe(false)
    expect(body.contains(closeControl())).toBe(false)
    expect(body.contains(confirmControl())).toBe(false)
  })

  it('moves the focus into the dialog on open and back on unmount', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const { unmount } = render(<DemoInfoModal open onClose={() => {}} />)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('moves and restores the focus with preventScroll', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      const { unmount } = render(<DemoInfoModal open onClose={() => {}} />)
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      unmount()
      // The dialog itself and the element that opened it both opt out of scrolling.
      expect(focus).toHaveBeenCalledTimes(2)
      expect(focus.mock.calls.every(([options]) => (options as FocusOptions | undefined)?.preventScroll === true)).toBe(true)
    } finally {
      focus.mockRestore()
    }
  })

  it('locks the scroll while mounted and restores the previous value', () => {
    document.body.style.overflow = 'scroll'
    const { unmount } = render(<DemoInfoModal open onClose={() => {}} />)
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body.style.overflow).toBe('scroll')
  })

  it('reserves the scrollbar gutter only when the scrollbar takes layout width', () => {
    // jsdom has no layout, so both branches are pinned through `clientWidth`.
    const html = document.documentElement as unknown as { clientWidth?: number }
    const stubbed = Object.prototype.hasOwnProperty.call(html, 'clientWidth')
    const previous = html.clientWidth
    const stubClientWidth = (value: number) => {
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value })
    }
    try {
      // A viewport that keeps its full width (overlay scrollbars): reserving a
      // gutter would itself widen the page, so nothing is touched.
      stubClientWidth(window.innerWidth)
      const overlay = render(<DemoInfoModal open onClose={() => {}} />)
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.documentElement.style.scrollbarGutter).toBe('')
      overlay.unmount()
      expect(document.documentElement.style.scrollbarGutter).toBe('')

      // A classic 15px scrollbar: the gutter keeps the width it occupied.
      stubClientWidth(window.innerWidth - 15)
      const classic = render(<DemoInfoModal open onClose={() => {}} />)
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.documentElement.style.scrollbarGutter).toBe('stable')
      classic.unmount()
      expect(document.body.style.overflow).toBe('')
      expect(document.documentElement.style.scrollbarGutter).toBe('')
    } finally {
      if (stubbed) stubClientWidth(previous ?? 0)
      else delete html.clientWidth
    }
  })

  it('reports Escape and removes its document listener on unmount', () => {
    const onClose = vi.fn()
    const { unmount } = render(<DemoInfoModal open onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a backdrop press only', () => {
    const onClose = vi.fn()
    render(<DemoInfoModal open onClose={onClose} />)
    const element = screen.getByRole('dialog')
    fireEvent.mouseDown(element)
    fireEvent.mouseDown(screen.getByText(i18n.t('demo_info.p2')))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(element.parentElement as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from the close icon and from the confirmation button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { unmount } = render(<DemoInfoModal open onClose={onClose} />)
    await user.click(closeControl())
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()

    render(<DemoInfoModal open onClose={onClose} />)
    await user.click(confirmControl())
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('localises the whole copy, both emphases and the controls', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<DemoInfoModal open onClose={() => {}} />)

    expect(heading()?.textContent).toBe('About the Demonstration Project')
    expect(paragraphTexts()).toEqual([
      i18n.t('demo_info.p1'),
      i18n.t('demo_info.p2'),
      `${i18n.t('demo_info.p3_bold')} ${i18n.t('demo_info.p3_rest')}`,
      i18n.t('demo_info.p4'),
      i18n.t('demo_info.p5'),
      `${i18n.t('demo_info.p6_bold')}${i18n.t('demo_info.p6_rest')}`,
    ])
    expect(paragraphTexts()).toHaveLength(6)
    expect(strongTexts()).toEqual([
      'The project does not conduct commercial activity, generate income or make a profit.',
      'The project is fully independent',
    ])
    expect(screen.getByRole('button', { name: 'Understood' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})

describe('DemoInfoModal exit lifecycle', () => {
  beforeEach(() => {
    cleanup()
    document.body.style.overflow = ''
    document.documentElement.style.scrollbarGutter = ''
  })
  afterEach(() => {
    cleanup()
    document.body.style.overflow = ''
    document.documentElement.style.scrollbarGutter = ''
  })

  it('keeps the dialog mounted until the exit animation completes', async () => {
    render(<ModalHost />)
    expect(dialog()).not.toBeNull()

    fireEvent.click(confirmControl())
    // The presence host has not removed the child yet: the exit is still running.
    expect(dialog()).not.toBeNull()

    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
  })

  it('holds the scroll lock through the exit and restores it afterwards', async () => {
    render(<ModalHost />)
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(confirmControl())
    expect(document.body.style.overflow).toBe('hidden')

    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
    expect(document.body.style.overflow).toBe('')
  })

  it('does not stack a second dialog when it is reopened during the exit', async () => {
    render(<ModalHost />)
    fireEvent.keyDown(document, { key: 'Escape' })
    // Reopen while the previous instance is still animating out.
    fireEvent.click(screen.getByRole('button', { name: 'открыть снова' }))

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(document.body.style.overflow).toBe('hidden')

    await waitFor(() => expect(heading()?.textContent).toBe('О демонстрационном проекте'))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
    expect(screen.queryAllByRole('dialog')).toHaveLength(0)
  })

  it('stays closable by every control after a cancelled exit', async () => {
    const user = userEvent.setup()
    render(<ModalHost />)

    await user.click(confirmControl())
    await user.click(screen.getByRole('button', { name: 'открыть снова' }))
    await waitFor(() => expect(dialog()).not.toBeNull())

    await user.click(closeControl())
    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
  })
})
