import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { DemoInfoModal } from './DemoInfoModal'
import i18n from '../i18n'

vi.mock('react-icons/fi', () => ({ FiX: () => <div data-testid="fi-x" /> }))

// `useReducedMotion` caches the media query result for the lifetime of the
// Motion module, so this file emulates the preference before the first render
// and lives apart from the regular component tests.
const queries: string[] = []
// jsdom does not implement `matchMedia` for every environment, so only the
// reduced-motion query is answered here and everything else stays untouched.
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

const dialog = () => screen.queryByRole('dialog')
const heading = () => dialog()?.querySelector('h2')

/** Controlled host so `onClose` really closes the modal, like the footer. */
function ModalHost() {
  const [open, setOpen] = useState(true)
  return <DemoInfoModal open={open} onClose={() => setOpen(false)} />
}

const nextFrames = (count: number) =>
  act(async () => {
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    }
  })

describe('DemoInfoModal with prefers-reduced-motion', () => {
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
    render(<DemoInfoModal open onClose={() => {}} />)
    expect(queries.some((query) => query.includes('prefers-reduced-motion'))).toBe(true)
  })

  it('shows the dialog without any vertical travel', async () => {
    render(<DemoInfoModal open onClose={() => {}} />)
    const panel = screen.getByRole('dialog') as HTMLElement
    expect(panel.style.transform).not.toContain('translateY')
    await waitFor(() => expect(panel.style.opacity).toBe('1'))
    expect(panel.style.transform === '' || panel.style.transform === 'none').toBe(true)
  })

  it('keeps the full dialog contract: focus, scroll lock, fixed heading and the six paragraphs', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()

    const { unmount } = render(<DemoInfoModal open onClose={() => {}} />)
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    expect(heading()?.textContent).toBe('О демонстрационном проекте')
    expect(dialog()?.querySelectorAll('.pc-demo-modal__body p')).toHaveLength(6)
    expect(dialog()?.querySelectorAll('.pc-demo-modal__body strong')).toHaveLength(2)
    expect(document.body.style.overflow).toBe('hidden')

    unmount()
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('closes without a timed fade and still releases the lock afterwards', async () => {
    render(<ModalHost />)
    expect(dialog()).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(screen.getByRole('button', { name: 'Понятно' }))
    // Sample every frame until the presence host removes the dialog: a
    // zero-duration exit may only ever be at full or zero opacity.
    const sampled: string[] = []
    for (let frame = 0; frame < 12 && dialog(); frame += 1) {
      sampled.push((dialog() as HTMLElement | null)?.style.opacity ?? '')
      await nextFrames(1)
    }
    expect(dialog()).toBeNull()
    expect(sampled.filter((value) => value !== '' && value !== '0' && value !== '1')).toHaveLength(0)
    expect(document.body.style.overflow).toBe('')
  })

  it('still closes with Escape', async () => {
    const onClose = vi.fn()
    render(<DemoInfoModal open onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
