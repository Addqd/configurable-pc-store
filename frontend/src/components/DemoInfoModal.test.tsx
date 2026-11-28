import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DemoInfoModal } from './DemoInfoModal'
import i18n from '../i18n'

vi.mock('react-icons/fi', () => ({ FiX: () => <div data-testid="fi-x" /> }))

const BODY_1 =
  'Этот сайт является демонстрационным проектом, созданным для портфолио разработчика. Он предназначен для демонстрации навыков веб-разработки, работы с frontend и backend, разворачивания приложения на VPS, а также проектирования красивых интерфейсов (UI/UX).'
const BODY_2 =
  'Представленные товары, цены и прочий реалистичный функционал, в том числе демо-оплата - используются исключительно в демонстрационных целях. Сайт не осуществляет реальную продажу товаров, не получает никакой прибыли (по факту, только убытки за счет расходов на аренду серверов) и не несет цели ввести кого либо в заблуждение.'

const dialog = () => screen.queryByRole('dialog')
const closeControl = () => screen.getByRole('button', { name: 'Закрыть' })
const confirmControl = () => screen.getByRole('button', { name: 'Понятно' })

/** Controlled host: the modal is driven by a `titleKey` exactly like the footer. */
function ModalHost({ initialKey = 'footer.privacy' }: { initialKey?: string }) {
  const [titleKey, setTitleKey] = useState<string | null>(initialKey)
  return (
    <>
      <button type="button" onClick={() => setTitleKey('footer.privacy')}>открыть снова</button>
      <DemoInfoModal titleKey={titleKey} onClose={() => setTitleKey(null)} />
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

  it('renders nothing while no entry is selected', () => {
    render(<DemoInfoModal titleKey={null} onClose={() => {}} />)
    expect(dialog()).toBeNull()
  })

  it('uses the selected footer key as the only dynamic part', () => {
    const { unmount } = render(<DemoInfoModal titleKey="footer.privacy" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Политика конфиденциальности')
    expect(screen.getByText(BODY_1)).toBeTruthy()
    expect(screen.getByText(BODY_2)).toBeTruthy()
    unmount()

    render(<DemoInfoModal titleKey="footer.telegram" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Telegram')
    expect(screen.getByText(BODY_1)).toBeTruthy()
    expect(screen.getByText(BODY_2)).toBeTruthy()
  })

  it('exposes the accessible dialog contract', () => {
    render(<DemoInfoModal titleKey="footer.offer" onClose={() => {}} />)
    const element = screen.getByRole('dialog')
    const heading = element.querySelector('h2')
    expect(element.getAttribute('aria-modal')).toBe('true')
    expect(heading?.id).toBeTruthy()
    expect(element.getAttribute('aria-labelledby')).toBe(heading?.id)
    expect(heading?.textContent).toBe('Публичная оферта')
    expect(closeControl()).toBeTruthy()
    expect(confirmControl()).toBeTruthy()
  })

  it('moves the focus into the dialog on open and back on unmount', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const { unmount } = render(<DemoInfoModal titleKey="footer.faq" onClose={() => {}} />)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('moves and restores the focus with preventScroll', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      const { unmount } = render(<DemoInfoModal titleKey="footer.faq" onClose={() => {}} />)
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
    const { unmount } = render(<DemoInfoModal titleKey="footer.email" onClose={() => {}} />)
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
      const overlay = render(<DemoInfoModal titleKey="footer.email" onClose={() => {}} />)
      expect(document.body.style.overflow).toBe('hidden')
      expect(document.documentElement.style.scrollbarGutter).toBe('')
      overlay.unmount()
      expect(document.documentElement.style.scrollbarGutter).toBe('')

      // A classic 15px scrollbar: the gutter keeps the width it occupied.
      stubClientWidth(window.innerWidth - 15)
      const classic = render(<DemoInfoModal titleKey="footer.email" onClose={() => {}} />)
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
    const { unmount } = render(<DemoInfoModal titleKey="footer.phone" onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a backdrop press only', () => {
    const onClose = vi.fn()
    render(<DemoInfoModal titleKey="footer.warranty" onClose={onClose} />)
    const element = screen.getByRole('dialog')
    fireEvent.mouseDown(element)
    fireEvent.mouseDown(screen.getByText(BODY_2))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(element.parentElement as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from the close icon and from the confirmation button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { unmount } = render(<DemoInfoModal titleKey="footer.terms" onClose={onClose} />)
    await user.click(closeControl())
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()

    render(<DemoInfoModal titleKey="footer.terms" onClose={onClose} />)
    await user.click(confirmControl())
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('localises the confirmation and close controls', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<DemoInfoModal titleKey="footer.delivery" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Delivery and payment')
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

    await waitFor(() => expect(dialog()?.querySelector('h2')?.textContent).toBe('Политика конфиденциальности'))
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
