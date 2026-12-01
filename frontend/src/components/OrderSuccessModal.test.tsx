import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '../test-utils'
import { OrderSuccessModal } from './OrderSuccessModal'
import type { Order } from '../stores/cartStore'
import i18n from '../i18n'

const dialog = () => screen.queryByRole('dialog')
const closeControl = () => screen.getByRole('button', { name: 'Закрыть' })

/** A confirmed server order, as `orderFromServer()` adapts it. */
const order = (overrides: Partial<Order> = {}): Order => ({
  id: 42, ownerId: '7', timestamp: Date.parse('2026-01-01T00:00:00Z'),
  total: 89990, itemCount: 2, items: [], ...overrides,
})

/** Controlled host: the dialog is driven by the confirmed order, like the pages. */
function ModalHost({ initial = order() }: { initial?: Order | null }) {
  const [confirmed, setConfirmed] = useState<Order | null>(initial)
  return (
    <>
      <button type="button" onClick={() => setConfirmed(order({ id: 7 }))}>подтвердить снова</button>
      <OrderSuccessModal order={confirmed} onClose={() => setConfirmed(null)} />
    </>
  )
}

describe('OrderSuccessModal', () => {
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

  it('renders nothing while no purchase is confirmed', () => {
    render(<OrderSuccessModal order={null} onClose={() => {}} />)
    expect(dialog()).toBeNull()
  })

  it('renders nothing for a session-invalidated confirmation', () => {
    render(<OrderSuccessModal order={order()} revoked onClose={() => {}} />)
    expect(dialog()).toBeNull()
    expect(screen.queryByText(/#000042/)).toBeNull()
  })

  it('unmounts immediately when an open confirmation is revoked, releasing the scroll lock', () => {
    const { rerender } = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    expect(dialog()).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')

    // A revoked confirmation is not a dismissal: no exit animation may keep the
    // private order data on screen.
    rerender(<OrderSuccessModal order={null} revoked onClose={() => {}} />)
    expect(dialog()).toBeNull()
    expect(screen.queryByText(/#000042/)).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('shows the confirmed order number, quantity and total', () => {
    render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Спасибо!')
    // Six digits, leading zeroes included, and the server's own numbers.
    expect(screen.getByText(/#000042/)).toBeTruthy()
    expect(screen.getByText(/на 2 товара/)).toBeTruthy()
    expect(screen.getByText(/89\s*990/)).toBeTruthy()
  })

  it('uses the plural form of the purchased quantity', () => {
    const { unmount } = render(<OrderSuccessModal order={order({ itemCount: 1 })} onClose={() => {}} />)
    expect(screen.getByText(/на 1 товар на сумму/)).toBeTruthy()
    unmount()

    render(<OrderSuccessModal order={order({ itemCount: 5 })} onClose={() => {}} />)
    expect(screen.getByText(/на 5 товаров на сумму/)).toBeTruthy()
  })

  it('counts a configured build line as the units the server confirmed', () => {
    // One configured PC build with quantity 2 is two purchased units: the count
    // comes from the order, never from the components of the build.
    render(<OrderSuccessModal order={order({ itemCount: 2, items: [{ id: 12, name: 'Gaming PC', price: 44995, quantity: 2, total: 89990, timestamp: 0, components: [{ category: 'cpu', name: 'CPU', specs: '', quantity: 1 }] }] })} onClose={() => {}} />)
    expect(screen.getByText(/на 2 товара/)).toBeTruthy()
    expect(screen.queryByText(/CPU/)).toBeNull()
  })

  it('offers exactly one action: the close button', () => {
    render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(closeControl()).toBeTruthy()
    expect(dialog()?.querySelectorAll('a')).toHaveLength(0)
  })

  it('exposes the accessible dialog contract', () => {
    render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    const element = screen.getByRole('dialog')
    const heading = element.querySelector('h2')
    const description = element.querySelector('p')
    expect(element.getAttribute('aria-modal')).toBe('true')
    expect(heading?.id).toBeTruthy()
    expect(element.getAttribute('aria-labelledby')).toBe(heading?.id)
    expect(description?.id).toBeTruthy()
    expect(element.getAttribute('aria-describedby')).toBe(description?.id)
  })

  it('moves the focus into the dialog on open and back on unmount', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const { unmount } = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('moves and restores the focus with preventScroll', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    try {
      const { unmount } = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      unmount()
      expect(focus).toHaveBeenCalledTimes(2)
      expect(focus.mock.calls.every(([options]) => (options as FocusOptions | undefined)?.preventScroll === true)).toBe(true)
    } finally {
      focus.mockRestore()
    }
  })

  it('keeps Tab inside the dialog', async () => {
    const user = userEvent.setup()
    // jsdom has no layout, so the visibility filter of the focus trap is stubbed to
    // report the real controls; the trap logic itself stays untouched.
    const rects = vi.spyOn(Element.prototype, 'getClientRects')
    rects.mockReturnValue({ length: 1, item: () => null } as unknown as DOMRectList)
    try {
      render(<OrderSuccessModal order={order()} onClose={() => {}} />)
      const element = screen.getByRole('dialog')
      await user.tab()
      expect(document.activeElement).toBe(closeControl())
      // Tab on the only control wraps back to it instead of leaving the dialog.
      await user.tab()
      expect(document.activeElement).toBe(closeControl())
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(closeControl())
      expect(element.contains(document.activeElement)).toBe(true)
    } finally {
      rects.mockRestore()
    }
  })

  it('locks the scroll while mounted and restores the previous value', () => {
    document.body.style.overflow = 'scroll'
    const { unmount } = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body.style.overflow).toBe('scroll')
  })

  it('reserves the scrollbar gutter only when the scrollbar takes layout width', () => {
    const html = document.documentElement as unknown as { clientWidth?: number }
    const stubbed = Object.prototype.hasOwnProperty.call(html, 'clientWidth')
    const previous = html.clientWidth
    const stubClientWidth = (value: number) => {
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value })
    }
    try {
      stubClientWidth(window.innerWidth)
      const overlay = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
      expect(document.documentElement.style.scrollbarGutter).toBe('')
      overlay.unmount()

      stubClientWidth(window.innerWidth - 15)
      const classic = render(<OrderSuccessModal order={order()} onClose={() => {}} />)
      expect(document.documentElement.style.scrollbarGutter).toBe('stable')
      classic.unmount()
      expect(document.documentElement.style.scrollbarGutter).toBe('')
    } finally {
      if (stubbed) stubClientWidth(previous ?? 0)
      else delete html.clientWidth
    }
  })

  it('reports Escape once and removes its document listener on unmount', () => {
    const onClose = vi.fn()
    const { unmount } = render(<OrderSuccessModal order={order()} onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a backdrop press only', () => {
    const onClose = vi.fn()
    render(<OrderSuccessModal order={order()} onClose={onClose} />)
    const element = screen.getByRole('dialog')
    fireEvent.mouseDown(element)
    fireEvent.mouseDown(screen.getByText(/#000042/))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(element.parentElement as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from the confirmation button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<OrderSuccessModal order={order()} onClose={onClose} />)
    await user.click(closeControl())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('localises the title, the description and the button', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<OrderSuccessModal order={order({ itemCount: 1 })} onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Thank you!')
    expect(screen.getByText(/for 1 item totaling/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})

describe('OrderSuccessModal exit lifecycle', () => {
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

  it('keeps the dialog mounted until the exit animation completes and releases the lock', async () => {
    render(<ModalHost />)
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(closeControl())
    // The presence host has not removed the child yet: the exit is still running.
    expect(dialog()).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')

    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
    expect(document.body.style.overflow).toBe('')
  })

  it('does not stack a second dialog when a new order is confirmed during the exit', async () => {
    render(<ModalHost />)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'подтвердить снова' }))

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await waitFor(() => expect(screen.getByText(/#000007/)).toBeTruthy())
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(dialog()).toBeNull(), { timeout: 2000 })
    expect(screen.queryAllByRole('dialog')).toHaveLength(0)
  })
})
