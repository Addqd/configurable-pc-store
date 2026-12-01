import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '../test-utils'
import { OrderSuccessModal } from './OrderSuccessModal'
import type { Order } from '../stores/cartStore'
import i18n from '../i18n'

// `useReducedMotion` caches the media query result for the lifetime of the Motion
// module, so this file emulates the preference before the first render and lives
// apart from the regular component tests.
const queries: string[] = []
const originalMatchMedia = window.matchMedia ? window.matchMedia.bind(window) : undefined
window.matchMedia = ((query: string) => {
  queries.push(query)
  if (query.includes('prefers-reduced-motion')) {
    return {
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }
  return originalMatchMedia ? originalMatchMedia(query) : ({ matches: false, media: query } as MediaQueryList)
}) as typeof window.matchMedia

const confirmed: Order = {
  id: 42, ownerId: '7', timestamp: Date.parse('2026-01-01T00:00:00Z'),
  total: 89990, itemCount: 2, items: [],
}

const dialog = () => screen.queryByRole('dialog')

/** Controlled host, exactly like the pages that own the confirmation. */
function ModalHost() {
  const [order, setOrder] = useState<Order | null>(confirmed)
  return <OrderSuccessModal order={order} onClose={() => setOrder(null)} />
}

const nextFrames = (count: number) =>
  act(async () => {
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    }
  })

describe('OrderSuccessModal with prefers-reduced-motion', () => {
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

  it('reads the reduced-motion preference through Motion', () => {
    render(<OrderSuccessModal order={confirmed} onClose={() => {}} />)
    expect(queries.some((query) => query.includes('prefers-reduced-motion'))).toBe(true)
  })

  it('shows the dialog without any vertical travel', async () => {
    render(<OrderSuccessModal order={confirmed} onClose={() => {}} />)
    const panel = screen.getByRole('dialog') as HTMLElement
    expect(panel.style.transform).not.toContain('translateY')
    await waitFor(() => expect(panel.style.opacity).toBe('1'))
    expect(panel.style.transform === '' || panel.style.transform === 'none').toBe(true)
  })

  it('keeps the full dialog contract and the confirmed numbers', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()

    const { unmount } = render(<OrderSuccessModal order={confirmed} onClose={() => {}} />)
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    expect(screen.getByText(/#000042 на 2 товара/)).toBeTruthy()
    expect(document.body.style.overflow).toBe('hidden')

    unmount()
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('closes without a timed fade and still releases the lock afterwards', async () => {
    render(<ModalHost />)
    expect(dialog()).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    // Sample every frame: a zero-duration exit may only ever be at full or zero opacity.
    const sampled: string[] = []
    for (let frame = 0; frame < 12 && dialog(); frame += 1) {
      sampled.push((dialog() as HTMLElement | null)?.style.opacity ?? '')
      await nextFrames(1)
    }
    expect(dialog()).toBeNull()
    expect(sampled.filter((value) => value !== '' && value !== '0' && value !== '1')).toHaveLength(0)
    expect(document.body.style.overflow).toBe('')
  })

  it('still closes with Escape', () => {
    const onClose = vi.fn()
    render(<OrderSuccessModal order={confirmed} onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
