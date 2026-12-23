import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { i18n } from '../../i18n'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import { AI_CHAT_STORAGE_KEY, resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { createMockAgentAdapter } from './mockAdapter'
import { clearUndoSnapshots } from './undoProposal'
import { useAccountStore } from '../../stores/accountStore'
import { useBuilderStore } from '../../stores/builderStore'
import type { AgentAdapter } from './types'

/**
 * Desktop UX repairs verified through the real rendered chat:
 *  - automatic closure on route navigation (compact, expanded, back/forward),
 *  - the localized thinking indicator,
 *  - the duration title,
 *  - navigation to the configurator after a successful application.
 */

const FAST = { stageDelayMs: 0, chunkDelayMs: 0 }

function LocationProbe() {
  const location = useLocation()
  return (
    <div
      data-testid="location"
      data-pathname={location.pathname}
      data-search={location.search}
      data-key={location.key}
    />
  )
}

function Navigator() {
  const navigate = useNavigate()
  return (
    <div>
      <button type="button" onClick={() => navigate('/products/test-gpu')}>
        go-product
      </button>
      <button type="button" onClick={() => navigate('/catalog?page=2')}>
        go-search
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        go-back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        go-forward
      </button>
    </div>
  )
}

function renderHost(initialPath = '/catalog') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <PCBuilderAIHost />
                <LocationProbe />
                <Navigator />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const panel = () => screen.queryByTestId('ai-chat-panel')
const launcher = () => screen.queryByTestId('ai-chat-launcher')
const input = () => screen.getByLabelText('Сообщение для PC Builder AI') as HTMLTextAreaElement
const locationEl = () => screen.getByTestId('location')

async function openChat() {
  fireEvent.click(launcher() as HTMLElement)
  await waitFor(() => expect(panel()).not.toBeNull())
}

async function sendAndWaitForAnswer(message: string) {
  fireEvent.change(input(), { target: { value: message } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(await screen.findByText('Предложенная конфигурация', {}, { timeout: 4000 })).toBeTruthy()
  await waitFor(() => expect(screen.getByText(/^Работал /)).toBeTruthy(), { timeout: 4000 })
}

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  setAgentAdapter(createMockAgentAdapter(FAST))
  document.body.style.overflow = ''
  document.documentElement.style.scrollbarGutter = ''
})

afterEach(() => {
  cleanup()
  resetAIChatStore()
  resetAttachmentRegistry()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  document.body.style.overflow = ''
  document.documentElement.style.scrollbarGutter = ''
})

describe('chat closure on route navigation', () => {
  it('closes the compact chat when a recommended product card navigates', async () => {
    renderHost('/catalog')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')

    const card = await screen.findByTestId(/^ai-product-card-/)
    fireEvent.click(card)

    await waitFor(() => expect(locationEl().dataset.pathname).not.toBe('/catalog'))
    await waitFor(() => expect(panel()).toBeNull())
    // History and thread survive: reopening shows the same conversation.
    const threadId = useAIChatStore.getState().threadId
    const messageCount = useAIChatStore.getState().messages.length
    await openChat()
    expect(useAIChatStore.getState().threadId).toBe(threadId)
    expect(useAIChatStore.getState().messages).toHaveLength(messageCount)
    expect(screen.getByText('Предложенная конфигурация')).toBeTruthy()
  })

  it('closes the expanded dialog and releases the scroll lock', async () => {
    renderHost('/catalog')
    await openChat()
    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(screen.getByText('go-product'))
    await waitFor(() => expect(panel()).toBeNull())
    await waitFor(() => expect(document.body.style.overflow).toBe(''))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('ai-chat-launcher')).not.toBeNull()
    expect(locationEl().dataset.pathname).toBe('/products/test-gpu')
  })

  it('supports browser Back and Forward navigation', async () => {
    renderHost('/catalog')
    await openChat()
    fireEvent.click(screen.getByText('go-product'))
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationEl().dataset.pathname).toBe('/products/test-gpu')

    await openChat()
    fireEvent.click(screen.getByText('go-back'))
    await waitFor(() => expect(locationEl().dataset.pathname).toBe('/catalog'))
    await waitFor(() => expect(panel()).toBeNull())

    await openChat()
    fireEvent.click(screen.getByText('go-forward'))
    await waitFor(() => expect(locationEl().dataset.pathname).toBe('/products/test-gpu'))
    await waitFor(() => expect(panel()).toBeNull())
  })

  it('keeps the chat open for unrelated state updates and query-only URL changes', async () => {
    renderHost('/catalog')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')

    // Theme/store updates never close the chat.
    act(() => {
      useBuilderStore.getState().claimDraft(null)
    })
    expect(panel()).not.toBeNull()

    // A search-only URL change is not a route navigation.
    fireEvent.click(screen.getByText('go-search'))
    await waitFor(() => expect(locationEl().dataset.search).toBe('?page=2'))
    expect(panel()).not.toBeNull()
  })
})

describe('thinking indicator and duration title', () => {
  it('shows exactly one localized thinking indicator while waiting, then removes it', async () => {
    let release: (() => void) | null = null
    const adapter: AgentAdapter = {
      id: 'controlled-adapter',
      async run(request, context) {
        context.emit({ type: 'run_started', runId: request.runId })
        await new Promise<void>((resolve) => {
          release = resolve
        })
        context.emit({ type: 'text_delta', runId: request.runId, delta: 'Готовый ответ.' })
        context.emit({ type: 'run_finished', runId: request.runId })
      },
    }
    setAgentAdapter(adapter)
    renderHost('/catalog')
    await openChat()

    fireEvent.change(input(), { target: { value: 'Сборка' } })
    fireEvent.keyDown(input(), { key: 'Enter' })

    const thinking = await screen.findByTestId('ai-thinking')
    expect(thinking.textContent).toBe('Думает...')
    expect(screen.getAllByTestId('ai-thinking')).toHaveLength(1)
    expect(screen.queryByText('Ответ появится здесь после завершения.')).toBeNull()

    await act(async () => {
      release?.()
    })
    await waitFor(() => expect(screen.queryByTestId('ai-thinking')).toBeNull())
    expect(await screen.findByText('Готовый ответ.')).toBeTruthy()
  })

  it('shows the English thinking text in an English conversation', async () => {
    await i18n.changeLanguage('en')
    const adapter: AgentAdapter = {
      id: 'controlled-en',
      async run(request, context) {
        context.emit({ type: 'run_started', runId: request.runId })
      },
    }
    setAgentAdapter(adapter)
    renderHost('/catalog')
    await openChat()
    const field = document.querySelector('.pc-ai-composer__input') as HTMLTextAreaElement
    fireEvent.change(field, { target: { value: 'Build a PC' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    const thinking = await screen.findByTestId('ai-thinking')
    expect(thinking.textContent).toBe('Thinking....')
    await i18n.changeLanguage('ru')
  })

  it('keeps a completed and restored duration stable instead of recalculating it', async () => {
    renderHost('/catalog')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')

    const titleBefore = screen.getByText(/^Работал /).textContent
    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}') as {
      messages?: Array<{ role: string; durationMs?: number | null }>
    }
    const assistant = stored.messages?.find((message) => message.role === 'assistant')
    expect(typeof assistant?.durationMs).toBe('number')

    // Close and reopen: the restored conversation keeps the same duration title.
    fireEvent.click(screen.getByLabelText('Закрыть чат'))
    await waitFor(() => expect(panel()).toBeNull())
    await openChat()
    expect(screen.getByText(/^Работал /).textContent).toBe(titleBefore)
  })

  it('tolerates restored history without timing data', async () => {
    const snapshot = {
      version: 1,
      ownerAccountId: null,
      threadId: 'thread-legacy',
      draft: '',
      messages: [
        {
          id: 'm1',
          role: 'user',
          createdAt: 1,
          text: 'Старый вопрос',
          attachments: [],
          activities: [],
          results: [],
          status: 'complete',
          activitiesOpen: false,
        },
        {
          id: 'm2',
          role: 'assistant',
          createdAt: 2,
          text: 'Старый ответ',
          attachments: [],
          activities: [{ id: 'a1', agent: 'catalog', state: 'completed' }],
          results: [],
          status: 'complete',
          activitiesOpen: true,
        },
      ],
    }
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(snapshot))
    renderHost('/catalog')
    // The snapshot is restored for the guest session on hydration.
    await act(async () => {
      useAIChatStore.getState().hydrateFor('guest', null)
    })
    await openChat()
    expect(screen.getByText('Старый ответ')).toBeTruthy()
    // No invented duration: the neutral completed title is used instead.
    expect(screen.getByText('Что сделали агенты')).toBeTruthy()
  })
})

describe('navigation to the configurator after successful application', () => {
  const rawProduct = (id: number, price = '20000.00') => ({
    product_id: id,
    slug: `p-${id}`,
    name: `Product ${id}`,
    category_slug: 'cpu',
    category_name: 'Процессор',
    product_type_name: 'Процессор',
    manufacturer_name: 'M',
    image_url: `/p-${id}.jpg`,
    price_rub: price,
    short_specs: ['8 ядер'],
    is_active: true,
    availability: 'in_stock',
    stock_quantity: 3,
    product_url: `/products/p-${id}`,
  })

  function mockValidation(valid = true) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (!url.includes('/api/v1/ai/proposals/validate')) {
        return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404 })
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        items: Array<{ slot: string; product_id: number }>
      }
      const slots: Record<string, number | null> = {
        cpu: null, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null,
      }
      for (const item of body.items) slots[item.slot] = item.product_id
      return new Response(
        JSON.stringify({
          valid,
          reasons: valid ? [] : ['price_changed'],
          slots,
          signature: 'sig',
          total_price_rub: String(body.items.length * 20000),
          compatibility: {
            overall_status: 'unknown',
            items: [],
            checked_product_ids: body.items.map((item) => item.product_id),
            source: 'backend',
          },
          products: body.items.map((item) => rawProduct(item.product_id)),
          stale: false,
          price_changed: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('applies once under rapid repeated clicks, closes the chat and opens /builder', async () => {
    const fetchMock = mockValidation(true)
    renderHost('/catalog')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')

    const button = screen.getByRole('button', { name: 'Применить конфигурацию' })
    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => expect(panel()).toBeNull())
    expect(locationEl().dataset.pathname).toBe('/builder')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(9001)
  })

  it('never navigates when the confirmation is cancelled', async () => {
    const fetchMock = mockValidation(true)
    renderHost('/catalog')
    await openChat()
    // Populate a conflicting slot so confirmation is required. The proposal is
    // still built from the current draft, so a replacement conflict appears.
    useBuilderStore.getState().setProduct('gpu', {
      id: 8001,
      slug: 'old-gpu',
      name: 'Old GPU 8001',
      price: 10000,
      image: '/old.jpg',
      category: 'Видеокарты',
      type: 'Видеокарта',
      manufacturer: 'OldBrand',
      rating: 0,
      reviewCount: 0,
      addedAt: '',
      specs: ['8 ГБ'],
      shortSpecs: ['8 ГБ'],
    })
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')
    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    const dialog = screen.queryByRole('alertdialog')
    if (dialog) {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    }
    expect(panel()).not.toBeNull()
    expect(locationEl().dataset.pathname).toBe('/catalog')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never navigates when validation fails', async () => {
    mockValidation(false)
    renderHost('/catalog')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')

    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    expect(await screen.findByText('Предложение не прошло проверку:')).toBeTruthy()
    expect(panel()).not.toBeNull()
    expect(locationEl().dataset.pathname).toBe('/catalog')
  })

  it('does not add a history entry when the customer is already on /builder', async () => {
    mockValidation(true)
    renderHost('/builder')
    await openChat()
    await sendAndWaitForAnswer('Подбери игровой ПК до 150 000 ₽ для 1440p')
    const keyBefore = locationEl().dataset.key

    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationEl().dataset.pathname).toBe('/builder')
    expect(locationEl().dataset.key).toBe(keyBefore)
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(9001)
  })
})
