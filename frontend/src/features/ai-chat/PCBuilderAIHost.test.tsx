import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import { AI_CHAT_STORAGE_KEY, resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { createMockAgentAdapter } from './mockAdapter'
import { DEMO_BUILD, DEMO_PRODUCTS, DEMO_WORKSTATION_PRODUCTS } from './mockFixtures'
import { clearUndoSnapshots, latestAppliedSnapshot, undoSnapshotCount } from './undoProposal'
import type { AgentAdapter, BuildChangeSetModel, BuildProposalModel } from './types'
import { useAccountStore } from '../../stores/accountStore'
import { selectionSignature, useBuilderStore } from '../../stores/builderStore'
import { notifications } from '../../lib/notifications'

const FAST = { stageDelayMs: 0, chunkDelayMs: 0 }

const account = (id: string) => ({
  id,
  email: `${id}@example.test`,
  username: id,
  displayName: id,
  avatar: '',
  createdAt: 0,
})

const setGuest = () =>
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })

const setAccount = (id: string) =>
  useAccountStore.setState({
    accounts: { [id]: { account: account(id) } },
    activeAccountId: id,
    sessionPhase: 'authenticated',
  })

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname}</div>
}

function renderHost(hidden = false, initialPath = '/') {
  // `AIProductCard` formats prices through the storefront formatter, which reads
  // the shared currency query: the provider is the same one the app mounts.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <PCBuilderAIHost hidden={hidden} />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const locationPath = () => screen.getByTestId('location').textContent

const panel = () => screen.queryByTestId('ai-chat-panel')
const launcher = () => screen.queryByTestId('ai-chat-launcher')
const input = () => screen.getByLabelText('Сообщение для PC Builder AI') as HTMLTextAreaElement

function openChat() {
  fireEvent.click(launcher() as HTMLElement)
}

async function sendMessage(text: string) {
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.keyDown(input(), { key: 'Enter' })
}

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  setGuest()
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

describe('PC Builder AI host — launcher, compact and expanded states', () => {
  it('starts closed with the launcher only, and opens the compact window', async () => {
    renderHost()
    expect(launcher()).not.toBeNull()
    expect(panel()).toBeNull()

    openChat()

    await waitFor(() => expect(panel()).not.toBeNull())
    expect(panel()?.dataset.mode).toBe('compact')
    expect(screen.getByText('PC Builder AI', { selector: 'h2' })).toBeTruthy()
    // The composer takes the keyboard so the visitor can type immediately.
    expect(document.activeElement).toBe(input())
  })

  it('expands into a centred dialog and collapses back without remounting the panel', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    const panelNode = panel() as HTMLElement
    const inputNode = input()

    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')
    // Same DOM nodes: nothing was remounted, so scroll and draft survive.
    expect(panel()).toBe(panelNode)
    expect(input()).toBe(inputNode)

    fireEvent.click(screen.getByLabelText('Свернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('compact'))
    expect(screen.getByRole('region')).toBeTruthy()
    expect(document.body.style.overflow).toBe('')
  })

  it('closes back to the launcher', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    fireEvent.click(screen.getByLabelText('Закрыть чат'))

    await waitFor(() => expect(panel()).toBeNull())
    await waitFor(() => expect(launcher()).not.toBeNull())
  })

  it('keeps the draft and the conversation across expand, collapse and close', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    fireEvent.change(input(), { target: { value: 'Черновик сообщения' } })

    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))
    expect(input().value).toBe('Черновик сообщения')

    fireEvent.click(screen.getByLabelText('Свернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('compact'))
    expect(input().value).toBe('Черновик сообщения')

    fireEvent.click(screen.getByLabelText('Закрыть чат'))
    await waitFor(() => expect(launcher()).not.toBeNull())
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    expect(input().value).toBe('Черновик сообщения')
  })

  it('collapses on Escape and closes on a second Escape', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(panel()?.dataset.mode).toBe('compact'))
    expect(document.body.style.overflow).toBe('')

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
  })

  it('is not rendered at all when the host is hidden (admin routes, error pages)', () => {
    renderHost(true)
    expect(launcher()).toBeNull()
    expect(panel()).toBeNull()
    expect(screen.queryByTestId('ai-chat-host')).toBeNull()
  })
})

describe('PC Builder AI host — conversation', () => {
  it('sends the chosen starter immediately and starts the run', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 30, chunkDelayMs: 5 }))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy()
    fireEvent.click(screen.getByText('Подбери игровой ПК до 150 000 ₽ для 1440p'))

    // No second click on Send: the starter is a user turn and the run is running.
    expect(useAIChatStore.getState().messages).toHaveLength(2)
    expect(useAIChatStore.getState().messages[0]).toMatchObject({
      role: 'user',
      text: 'Подбери игровой ПК до 150 000 ₽ для 1440p',
    })
    expect(useAIChatStore.getState().pendingRunId).not.toBeNull()
    expect(input().value).toBe('')
    expect(await screen.findByText('Ход работы')).toBeTruthy()
  })

  it('never starts a second run when a starter is clicked again while one is pending', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 400, chunkDelayMs: 5 }))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    const starter = screen.getByText('Собери тихую конфигурацию для работы')
    fireEvent.click(starter)
    const runAfterFirstClick = useAIChatStore.getState().pendingRunId
    // The welcome state is gone, but a programmatic second send must be refused too.
    expect(useAIChatStore.getState().send({ text: 'Собери тихую конфигурацию для работы' })).toBeNull()
    expect(useAIChatStore.getState().messages).toHaveLength(2)
    expect(useAIChatStore.getState().pendingRunId).toBe(runAfterFirstClick)
  })

  it('answers each starter with its own scenario and does not use demo UI', async () => {
    setAgentAdapter(createMockAgentAdapter(FAST))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    // 1. gaming build → full build proposal visible by default
    fireEvent.click(screen.getByText('Подбери игровой ПК до 150 000 ₽ для 1440p'))
    expect(await screen.findByText('Предложенная конфигурация')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Применить конфигурацию' })).toBeTruthy()
    expect(screen.queryByText('Посмотреть вариант')).toBeNull()
    expect(screen.queryByText(/Демонстрационные данные/)).toBeNull()
    await waitFor(() => expect(useAIChatStore.getState().pendingRunId).toBeNull())

    // 2. comparison → no configuration card at all
    useAIChatStore.getState().clearConversation()
    await waitFor(() => expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy())
    fireEvent.click(screen.getByText('Что важнее для 1440p: процессор или видеокарта?'))
    expect(await screen.findByText(/видеокарта обычно сильнее влияет/)).toBeTruthy()
    expect(screen.queryByText('Предложенная конфигурация')).toBeNull()
    expect(screen.queryByText('Посмотреть вариант')).toBeNull()
    await waitFor(() => expect(useAIChatStore.getState().pendingRunId).toBeNull())

    // 3. quiet workstation → its own real-shaped fixture products
    useAIChatStore.getState().clearConversation()
    await waitFor(() => expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy())
    fireEvent.click(screen.getByText('Собери тихую конфигурацию для работы'))
    expect(await screen.findByText('Test CPU X16-7950')).toBeTruthy()
    expect(screen.getByText('Test SSD 2 TB NVMe Gen4')).toBeTruthy()
    expect(screen.queryByText('Test CPU X8-7800X3D')).toBeNull()
  })

  it('sends on Enter, keeps Shift+Enter for a newline and shows the mock activity', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 40, chunkDelayMs: 5 }))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    fireEvent.change(input(), { target: { value: 'Первая строка' } })
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })
    expect(useAIChatStore.getState().messages).toHaveLength(0)

    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(await screen.findByText('Ход работы')).toBeTruthy()
    expect(screen.getByText('Первая строка')).toBeTruthy()
    expect(useAIChatStore.getState().messages[1].activities).toHaveLength(3)
    // While the run is active the composer offers cancellation instead of sending.
    expect(screen.getByLabelText('Остановить ответ')).toBeTruthy()

    expect(await screen.findByText('Предложенная конфигурация', {}, { timeout: 4000 })).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/^Работал /)).toBeTruthy(), { timeout: 4000 })
  })

  it('renders the completed answer with the real-shaped configuration, agents and products', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери игровой ПК до 150 000 ₽ для 1440p')

    expect(await screen.findByText('Предложенная конфигурация')).toBeTruthy()
    expect(await screen.findByText(/Подобрала комплектующие в рамках бюджета/)).toBeTruthy()
    expect(screen.getAllByText('Процессор').length).toBeGreaterThan(0)
    expect(screen.getByText('Совместимо')).toBeTruthy()
    expect(await screen.findByText(/^Работал /)).toBeTruthy()
    expect(screen.getByText('Catalog Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Builder Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Value Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Подходящие комплектующие')).toBeTruthy()
    expect(screen.getAllByText('Test GPU RTX-D 4070 Super').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Демонстрационные данные/)).toBeNull()
    expect(screen.getByText('Применить конфигурацию')).toBeTruthy()
  })

  it('lets the visitor fold the finished agent activity away and open it again', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')

    const heading = await screen.findByText(/^Работал /)
    expect(screen.getByText('Catalog Agent - Завершено')).toBeTruthy()

    fireEvent.click(heading.closest('button') as HTMLElement)
    await waitFor(() => expect(screen.queryByText('Catalog Agent - Завершено')).toBeNull())

    fireEvent.click(heading.closest('button') as HTMLElement)
    await waitFor(() => expect(screen.getByText('Catalog Agent - Завершено')).toBeTruthy())
  })

  it('stops a running response from the composer', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 500, chunkDelayMs: 5 }))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')

    fireEvent.click(await screen.findByLabelText('Остановить ответ'))

    expect(await screen.findByText('Ответ остановлен.')).toBeTruthy()
    expect(useAIChatStore.getState().messages[1].status).toBe('cancelled')
    expect(useAIChatStore.getState().pendingRunId).toBeNull()
    expect(screen.getByLabelText('Отправить сообщение')).toBeTruthy()
  })

  it('shows a readable failure note when the adapter fails', async () => {
    setAgentAdapter({
      id: 'failing-adapter',
      run: async () => {
        throw new Error('boom')
      },
    })
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')

    expect(await screen.findByText('Не удалось получить ответ. Попробуйте ещё раз.')).toBeTruthy()
    expect(useAIChatStore.getState().messages[1].status).toBe('failed')
  })

  it('asks for confirmation before clearing and then empties the conversation', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')
    await screen.findByText('Предложенная конфигурация')

    fireEvent.click(screen.getByLabelText('Очистить историю диалога'))
    expect(await screen.findByText('Очистить историю диалога?')).toBeTruthy()
    expect(useAIChatStore.getState().messages).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }))
    await waitFor(() => expect(useAIChatStore.getState().messages).toHaveLength(0))
    expect(await screen.findByText('Чем помочь со сборкой?')).toBeTruthy()
  })

  it('renders clear confirmation as a compact centered modal with safe cancel, Escape and focus restore', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')
    await screen.findByText('Предложенная конфигурация')
    const clearButton = screen.getByLabelText('Очистить историю диалога')
    clearButton.focus()
    fireEvent.click(clearButton)

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.className).toContain('max-w-sm')
    expect(dialog.className).toContain('rounded-xl')
    expect(dialog.className).toContain('bg-surface')
    expect(dialog.parentElement?.className).toContain('fixed inset-0 z-[130]')
    expect(dialog.parentElement?.className).toContain('items-center justify-center')
    // Cancel is the safe default and receives focus first.
    expect(document.activeElement?.textContent).toContain('Отмена')

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(useAIChatStore.getState().messages).toHaveLength(2)
    await waitFor(() => expect(document.activeElement).toBe(clearButton))
    // The chat panel itself stayed open; Escape cancelled only the dialog.
    expect(panel()).not.toBeNull()
  })
})

describe('PC Builder AI host — attachments', () => {
  const fileInput = () => {
    const element = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(element).not.toBeNull()
    return element
  }

  it('rejects a non-image file with readable feedback', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    fireEvent.change(fileInput(), {
      target: { files: [new File(['x'], 'notes.pdf', { type: 'application/pdf' })] },
    })

    expect(await screen.findByText('Файл «notes.pdf» не добавлен: поддерживаются только изображения PNG, JPEG, WebP и GIF.'))
      .toBeTruthy()
    expect(useAIChatStore.getState().messages).toHaveLength(0)
  })

  it('adds a local preview, lets the visitor remove it and sends the metadata only', async () => {
    const createObjectURL = vi.fn(() => 'blob:local/preview')
    const revokeObjectURL = vi.fn()
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL

    try {
      renderHost()
      openChat()
      await waitFor(() => expect(panel()).not.toBeNull())

      fireEvent.change(fileInput(), {
        target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] },
      })

      const chip = await screen.findByTitle('photo.png')
      expect(chip.textContent).toContain('photo.png')

      fireEvent.click(screen.getByLabelText('Удалить вложение photo.png'))
      await waitFor(() => expect(screen.queryByTitle('photo.png')).toBeNull())
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:local/preview')

      fireEvent.change(fileInput(), {
        target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] },
      })
      await screen.findByTitle('photo.png')
      await sendMessage('Смотри скриншот')
      await waitFor(() => expect(useAIChatStore.getState().messages[0].attachments).toHaveLength(1))
      expect(createObjectURL).toHaveBeenCalled()
    } finally {
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
    }
  })
})

describe('PC Builder AI host — deterministic apply and rollback', () => {
  const products = [...DEMO_PRODUCTS, ...DEMO_WORKSTATION_PRODUCTS]
  const rawProduct = (id: number) => {
    if (id === 8001) {
      return {
        product_id: 8001,
        slug: 'old-gpu',
        name: 'Old GPU 8001',
        category_slug: 'gpu',
        category_name: 'Видеокарты',
        product_type_name: 'Видеокарта',
        manufacturer_name: 'OldBrand',
        image_url: '/old.jpg',
        price_rub: '10000.00',
        short_specs: ['8 ГБ'],
        is_active: true,
        availability: 'in_stock',
        stock_quantity: 1,
        product_url: '/products/old-gpu',
      }
    }
    const ref = products.find((item) => item.productId === id)
    if (!ref) throw new Error(`unknown fixture product ${id}`)
    return {
      product_id: ref.productId,
      slug: ref.slug,
      name: ref.name,
      category_slug: ref.categorySlug,
      category_name: ref.categoryName,
      product_type_name: ref.productTypeName,
      manufacturer_name: ref.manufacturerName,
      image_url: ref.imageUrl,
      price_rub: String(ref.priceRub),
      short_specs: ref.shortSpecs,
      is_active: ref.isActive,
      availability: ref.availability,
      stock_quantity: ref.stockQuantity,
      product_url: ref.productUrl,
    }
  }
  const slotsResponse = (items: Array<{ slot: string; product_id: number }>) => {
    const slots: Record<string, number | null> = {
      cpu: null, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null,
    }
    for (const item of items) slots[item.slot] = item.product_id
    return slots
  }
  function mockValidationFetch(overrides: { valid?: boolean; reasons?: string[]; stale?: boolean } = {}) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (!url.includes('/api/v1/ai/proposals/validate')) throw new Error(`Unexpected fetch: ${url}`)
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        items: Array<{ slot: string; product_id: number }>
      }
      return new Response(
        JSON.stringify({
          valid: overrides.valid ?? true,
          reasons: overrides.reasons ?? [],
          slots: slotsResponse(body.items),
          signature: 'test-signature',
          total_price_rub: '122470.00',
          compatibility: {
            overall_status: 'unknown',
            items: [],
            checked_product_ids: body.items.map((item) => item.product_id),
            source: 'backend',
          },
          products: body.items.map((item) => rawProduct(item.product_id)),
          stale: overrides.stale ?? false,
          price_changed: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }
  const oldGpu = {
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
  }
  function emitProposalAdapter(makeProposal: () => BuildProposalModel): AgentAdapter {
    return {
      id: 'test-proposal-adapter',
      async run(request, context) {
        context.emit({ type: 'run_started', runId: request.runId })
        context.emit({
          type: 'result',
          runId: request.runId,
          result: { kind: 'build_proposal', id: `${request.runId}-p`, proposal: makeProposal() },
        })
        context.emit({ type: 'text_delta', runId: request.runId, delta: 'Готово' })
        context.emit({ type: 'run_finished', runId: request.runId })
      },
    }
  }
  function emitChangesetAdapter(make: () => BuildChangeSetModel): AgentAdapter {
    return {
      id: 'test-changeset-adapter',
      async run(request, context) {
        context.emit({ type: 'run_started', runId: request.runId })
        context.emit({
          type: 'result',
          runId: request.runId,
          result: { kind: 'build_changeset', id: `${request.runId}-c`, changeset: make() },
        })
        context.emit({ type: 'run_finished', runId: request.runId })
      },
    }
  }

  it('applies a validated configuration atomically without auto-saving', async () => {
    const fetchMock = mockValidationFetch()
    setAgentAdapter(createMockAgentAdapter(FAST))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери игровой ПК')
    await screen.findByText('Предложенная конфигурация')

    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    // A successful application closes the chat and navigates to the configurator.
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationPath()).toBe('/builder')

    const selections = useBuilderStore.getState().selections
    expect(selections.cpu?.id).toBe(9001)
    expect(selections.gpu?.id).toBe(9002)
    expect(selections.ram?.id).toBe(9003)
    expect(useBuilderStore.getState().editingBuildId).toBeNull()
    expect(undoSnapshotCount()).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body.baseline_signature).toBe(body.current_signature)
    expect(body.expected_total_rub).toBe(122470)
  })

  it('requires explicit confirmation before overwriting a populated slot', async () => {
    mockValidationFetch()
    useBuilderStore.getState().setProduct('gpu', oldGpu)
    setAgentAdapter(
      emitProposalAdapter(() => ({
        ...DEMO_BUILD,
        baselineSignature: selectionSignature(useBuilderStore.getState().selections),
        applyMode: 'review_replacements',
        items: DEMO_BUILD.items.map((item) =>
          item.slot === 'gpu'
            ? { slot: 'gpu', productId: DEMO_PRODUCTS[1].productId, product: DEMO_PRODUCTS[1] }
            : item,
        ),
      })),
    )
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Замени видеокарту')
    await screen.findByText('Предложенная конфигурация')

    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('Old GPU 8001')
    expect(dialog.textContent).toContain('Test GPU RTX-D 4070 Super')
    // Nothing was overwritten yet.
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(8001)
    expect(undoSnapshotCount()).toBe(0)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить конфигурацию' }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationPath()).toBe('/builder')
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(9002)
    // The replaced selection is preserved as the pre-apply snapshot.
    expect(latestAppliedSnapshot()?.slots.gpu).toBe(8001)
  })

  it('rejects a stale proposal when the draft changed during generation', async () => {
    const fetchMock = mockValidationFetch()
    useBuilderStore.getState().setProduct('gpu', oldGpu)
    let capturedSignature = ''
    setAgentAdapter(
      emitProposalAdapter(() => {
        capturedSignature = selectionSignature(useBuilderStore.getState().selections)
        return {
          ...DEMO_BUILD,
          baselineSignature: capturedSignature,
          applyMode: 'review_replacements',
        }
      }),
    )
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери сборку')
    await screen.findByText('Предложенная конфигурация')

    // The draft changes after the proposal was generated.
    useBuilderStore.getState().removeProduct('gpu')
    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    expect(
      await screen.findByText('Черновик изменился, пока готовился ответ. Попросите собрать предложение заново.'),
    ).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
    // A stale proposal never navigates and keeps the chat open.
    expect(panel()).not.toBeNull()
    expect(locationPath()).toBe('/')
  })

  it('shows backend rejection reasons and applies nothing', async () => {
    mockValidationFetch({ valid: false, reasons: ['price_changed'] })
    setAgentAdapter(createMockAgentAdapter(FAST))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери игровой ПК')
    await screen.findByText('Предложенная конфигурация')

    fireEvent.click(screen.getByRole('button', { name: 'Применить конфигурацию' }))
    expect(await screen.findByText('Предложение не прошло проверку:')).toBeTruthy()
    expect(screen.getByText('Цена изменилась — предложение нужно обновить.')).toBeTruthy()
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
    expect(panel()).not.toBeNull()
    expect(locationPath()).toBe('/')
  })

  it('applies a change set and restores the exact previous state on rollback', async () => {
    mockValidationFetch()
    useBuilderStore.getState().setProduct('gpu', oldGpu)
    const newGpu = DEMO_PRODUCTS[1]
    setAgentAdapter(
      emitChangesetAdapter(() => ({
        proposalId: 'change-1',
        title: 'Замена видеокарты',
        reason: '',
        baselineSignature: selectionSignature(useBuilderStore.getState().selections),
        changes: [
          {
            slot: 'gpu',
            operation: 'replace',
            oldProductId: 8001,
            newProductId: 9002,
            oldProduct: oldGpuCard,
            newProduct: newGpu,
            reason: '',
          },
        ],
        totalBefore: 10000,
        totalAfter: newGpu.priceRub,
        compatibility: null,
        reversalOf: null,
        applyMode: 'review_replacements',
      })),
    )
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Замени видеокарту')
    await screen.findByText('Замена видеокарты')

    fireEvent.click(screen.getByRole('button', { name: 'Применить изменения' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить изменения' }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationPath()).toBe('/builder')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(9002)
    expect(latestAppliedSnapshot()?.slots.gpu).toBe(8001)

    // The conversation survived: reopening resumes the same thread, and the
    // rollback proposal (computed from the real previous snapshot) restores 8001.
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    setAgentAdapter(
      emitChangesetAdapter(() => ({
        proposalId: 'rollback-1',
        title: 'Возврат к предыдущей конфигурации',
        reason: '',
        baselineSignature: selectionSignature(useBuilderStore.getState().selections),
        changes: [
          {
            slot: 'gpu',
            operation: 'replace',
            oldProductId: 9002,
            newProductId: 8001,
            oldProduct: newGpu,
            newProduct: oldGpuCard,
            reason: '',
          },
        ],
        totalBefore: newGpu.priceRub,
        totalAfter: 10000,
        compatibility: null,
        reversalOf: 'change-1',
        applyMode: 'review_replacements',
      })),
    )
    await sendMessage('верни всё как было')
    await screen.findByText('Возврат к предыдущей конфигурации')
    const changesetCards = screen.getAllByTestId('ai-build-changeset')
    const rollbackCard = changesetCards[changesetCards.length - 1]
    fireEvent.click(within(rollbackCard).getByRole('button', { name: 'Применить изменения' }))
    const rollbackDialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(rollbackDialog).getByRole('button', { name: 'Применить изменения' }))
    await waitFor(() => expect(useBuilderStore.getState().selections.gpu?.id).toBe(8001))
    // Already on the configurator: no redundant history entry is created and
    // the chat still closes.
    await waitFor(() => expect(panel()).toBeNull())
    expect(locationPath()).toBe('/builder')
  })
})

const oldGpuCard = {
  productId: 8001,
  slug: 'old-gpu',
  name: 'Old GPU 8001',
  categorySlug: 'gpu',
  categoryName: 'Видеокарты',
  productTypeName: 'Видеокарта',
  manufacturerName: 'OldBrand',
  imageUrl: '/old.jpg',
  priceRub: 10000,
  shortSpecs: ['8 ГБ'],
  isActive: true,
  availability: 'in_stock' as const,
  stockQuantity: 1,
  productUrl: '/products/old-gpu',
}

describe('PC Builder AI host — launcher and focus behaviour', () => {
  it('shows only the robot icon, with an accessible name and tooltip', () => {
    renderHost()
    const button = launcher() as HTMLElement
    expect(button.textContent?.trim()).toBe('')
    expect(button.getAttribute('aria-label')).toBe('Открыть PC Builder AI')
    expect(button.getAttribute('title')).toBe('Открыть PC Builder AI')
    expect(button.querySelector('svg')).not.toBeNull()
  })

  it('keeps the keyboard in the composer while a response streams', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 30, chunkDelayMs: 5 }))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери сборку')
    await screen.findByText('Предложенная конфигурация', {}, { timeout: 4000 })

    input().focus()
    fireEvent.change(input(), { target: { value: 'печатаю' } })
    fireEvent.change(input(), { target: { value: 'печатаю дальше' } })
    expect(document.activeElement).toBe(input())
  })

  it('ignores Enter that only confirms an IME composition', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    fireEvent.change(input(), { target: { value: 'にほん' } })
    fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229, isComposing: true })
    expect(useAIChatStore.getState().messages).toHaveLength(0)

    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(useAIChatStore.getState().messages).toHaveLength(2)
  })
})

describe('PC Builder AI host — visibility and notifications', () => {
  it('folds an expanded dialog back to the floating window when the host is hidden', async () => {
    const { rerender } = renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    fireEvent.click(screen.getByLabelText('Развернуть окно'))
    await waitFor(() => expect(panel()?.dataset.mode).toBe('expanded'))

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PCBuilderAIHost hidden />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(useAIChatStore.getState().mode).toBe('compact'))
    expect(document.body.style.overflow).toBe('')
  })

  it('lifts the widget by the notification stack while notifications are visible', async () => {
    renderHost()
    await waitFor(() => expect(launcher()).not.toBeNull())
    const host = screen.getByTestId('ai-chat-host')
    expect(host.style.getPropertyValue('--pc-ai-lift')).toBe('0px')

    await act(async () => {
      notifications.info('notifications.account.saved', { session: null })
    })

    // No layout exists in jsdom, so the deterministic fallback applies.
    await waitFor(() => expect(host.style.getPropertyValue('--pc-ai-lift')).toBe('100px'))
  })
})

describe('PC Builder AI host — session isolation in the UI', () => {
  it('never shows the history of another account and restores the own one after a reload', async () => {
    setAccount('alice')
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка для Алисы')
    await screen.findByText('Предложенная конфигурация')
    const stored = sessionStorage.getItem(AI_CHAT_STORAGE_KEY)
    expect(stored).toContain('alice')

    // Another account signs in: the previous conversation disappears.
    await act(async () => {
      setAccount('bob')
    })
    await waitFor(() => expect(screen.queryByText('Сборка для Алисы')).toBeNull())
    expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy()

    // The same account returns: its own conversation is restored from the tab.
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, stored as string)
    await act(async () => {
      setAccount('alice')
    })
    await waitFor(() => expect(screen.getByText('Сборка для Алисы')).toBeTruthy())
  })
})
