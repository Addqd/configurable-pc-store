import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import { resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { useAccountStore } from '../../stores/accountStore'

vi.mock('react-icons/lu', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return new Proxy(actual, {
    get: (target, key: string) => (key in target ? () => <span data-testid={`icon-${key}`} /> : undefined),
  })
})

// `useReducedMotion` caches the media query result for the lifetime of the Motion
// module, so this file emulates the preference before the first render and lives
// apart from the regular tests (same approach as DemoInfoModal.reduced-motion).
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

const panel = () => screen.queryByTestId('ai-chat-panel')

const nextFrames = (count: number) =>
  act(async () => {
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    }
  })

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  setAgentAdapter({ id: 'noop', run: async () => {} })
})

afterEach(() => {
  cleanup()
  resetAIChatStore()
  resetAttachmentRegistry()
  sessionStorage.clear()
})

describe('PC Builder AI with prefers-reduced-motion', () => {
  it('reads the reduced-motion preference through Motion', () => {
    render(
      <MemoryRouter>
        <PCBuilderAIHost />
      </MemoryRouter>,
    )
    expect(queries.some((query) => query.includes('prefers-reduced-motion'))).toBe(true)
  })

  it('opens the panel without a scaling entrance', async () => {
    render(
      <MemoryRouter>
        <PCBuilderAIHost />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())
    const element = panel() as HTMLElement
    expect(element.style.transform === '' || element.style.transform === 'none').toBe(true)
    await waitFor(() => expect(element.style.opacity).toBe('1'))
  })

  it('switches between the floating window and the dialog without a transform animation', async () => {
    render(
      <MemoryRouter>
        <PCBuilderAIHost />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())

    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await nextFrames(6)
    expect(panel()?.dataset.mode).toBe('expanded')
    const style = (panel() as HTMLElement).style.transform
    expect(style === '' || style === 'none').toBe(true)
    expect(useAIChatStore.getState().mode).toBe('expanded')
  })
})
