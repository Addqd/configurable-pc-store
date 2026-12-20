import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import { resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { createMockAgentAdapter } from './mockAdapter'
import { useAccountStore } from '../../stores/accountStore'

/**
 * Scroll following and composer geometry.
 *
 * jsdom has no layout, so the metrics the component reads are provided explicitly:
 * the scroller reports a fixed client height and a content height that grows per
 * message, and the textarea reports a content height derived from the draft.
 */

const panel = () => screen.queryByTestId('ai-chat-panel')
const scroller = () => document.querySelector('.pc-ai-messages') as HTMLElement
const textarea = () => screen.getByLabelText('Сообщение для PC Builder AI') as HTMLTextAreaElement

function renderHost() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PCBuilderAIHost />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function flushFrames(count = 3) {
  await act(async () => {
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    }
  })
}

/** Gives the scroller a measurable geometry so scroll handling can be observed. */
function stubScrollerGeometry(clientHeight = 200) {
  const element = scroller()
  const state = { scrollTop: 0, contentHeight: 400 }
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => state.contentHeight,
  })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (value: number) => {
      state.scrollTop = value
    },
  })
  return { element, state }
}

let contentHeight = 36

function stubTextareaHeight() {
  const element = textarea()
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => contentHeight,
  })
}

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 }))
  contentHeight = 36
})

afterEach(() => {
  cleanup()
  resetAIChatStore()
  resetAttachmentRegistry()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('conversation scrolling', () => {
  it('follows the bottom while the view is pinned to it', async () => {
    renderHost()
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())

    const { state } = stubScrollerGeometry()
    fireEvent.change(textarea(), { target: { value: 'Первое сообщение' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await flushFrames()

    // The bottom target is the maximum scroll position (scrollHeight - clientHeight).
    await waitFor(() => expect(state.scrollTop).toBe(200))

    // A streamed answer grows the content; the pinned view keeps following it.
    state.contentHeight = 900
    await act(async () => {
      useAIChatStore.getState().applyEvent({
        type: 'text_delta',
        runId: useAIChatStore.getState().pendingRunId ?? 'none',
        delta: ' ещё текст',
      })
    })
    await flushFrames()
    await waitFor(() => expect(state.scrollTop).toBe(700))
  })

  it('does not interrupt a reader who scrolled up, and a new message pins the view again', async () => {
    renderHost()
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())

    const { state, element } = stubScrollerGeometry()
    fireEvent.change(textarea(), { target: { value: 'Первое сообщение' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await flushFrames()
    await waitFor(() => expect(state.scrollTop).toBe(200))

    // The reader scrolls to the top: far more than the pin threshold away.
    state.scrollTop = 0
    fireEvent.scroll(element)
    state.contentHeight = 1200
    await act(async () => {
      useAIChatStore.getState().applyEvent({
        type: 'text_delta',
        runId: useAIChatStore.getState().pendingRunId ?? 'none',
        delta: ' новый текст',
      })
    })
    await flushFrames()
    expect(state.scrollTop).toBe(0)

    // Sending a message is an explicit request to see the new turn.
    useAIChatStore.getState().cancelRun()
    fireEvent.change(textarea(), { target: { value: 'Второе сообщение' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await flushFrames()
    await waitFor(() => expect(state.scrollTop).toBe(1000))
  })

  it('keeps a pinned view at the bottom when the panel becomes the dialog', async () => {
    renderHost()
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())

    const { state } = stubScrollerGeometry()
    fireEvent.change(textarea(), { target: { value: 'Сообщение' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await flushFrames()

    // The dialog is taller, so the same content no longer reaches the bottom.
    state.contentHeight = 900
    Object.defineProperty(scroller(), 'clientHeight', { configurable: true, get: () => 500 })
    state.scrollTop = 0
    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))
    await flushFrames()

    await waitFor(() => expect(state.scrollTop).toBe(400))
  })
})

describe('composer textarea', () => {
  it('grows with its content, stops at the maximum and collapses again', async () => {
    renderHost()
    fireEvent.click(screen.getByTestId('ai-chat-launcher'))
    await waitFor(() => expect(panel()).not.toBeNull())
    stubTextareaHeight()
    const element = textarea()

    // One line.
    contentHeight = 36
    fireEvent.change(element, { target: { value: 'одна строка' } })
    expect(element.style.height).toBe('36px')
    expect(element.style.overflowY).toBe('hidden')

    // Three lines.
    contentHeight = 90
    fireEvent.change(element, { target: { value: 'первая\nвторая\nтретья' } })
    expect(element.style.height).toBe('90px')
    expect(element.style.overflowY).toBe('hidden')

    // Beyond the maximum: the field stops growing and scrolls internally.
    contentHeight = 400
    fireEvent.change(element, { target: { value: 'много\nстрок\nтекста\nздесь' } })
    expect(element.style.height).toBe('132px')
    expect(element.style.overflowY).toBe('auto')

    // Clearing it returns to the single-line height with no internal scrolling.
    contentHeight = 36
    fireEvent.change(element, { target: { value: '' } })
    expect(element.style.height).toBe('36px')
    expect(element.style.overflowY).toBe('hidden')
  })
})
