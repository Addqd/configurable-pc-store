import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import { AI_CHAT_STORAGE_KEY, resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { createMockAgentAdapter } from './mockAdapter'
import { useAccountStore } from '../../stores/accountStore'
import { useBuilderStore } from '../../stores/builderStore'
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

function renderHost(hidden = false) {
  // `AIProductCard` formats prices through the storefront formatter, which reads
  // the shared currency query: the provider is the same one the app mounts.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PCBuilderAIHost hidden={hidden} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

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
  setGuest()
  setAgentAdapter(createMockAgentAdapter(FAST))
  document.body.style.overflow = ''
  document.documentElement.style.scrollbarGutter = ''
})

afterEach(() => {
  cleanup()
  resetAIChatStore()
  resetAttachmentRegistry()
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

  it('answers each starter with its own demonstration scenario', async () => {
    setAgentAdapter(createMockAgentAdapter(FAST))
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())

    // 1. gaming build → build card
    fireEvent.click(screen.getByText('Подбери игровой ПК до 150 000 ₽ для 1440p'))
    expect(await screen.findByText('Вариант сборки подготовлен')).toBeTruthy()
    await waitFor(() => expect(useAIChatStore.getState().pendingRunId).toBeNull())

    // 2. comparison → no configuration card at all
    useAIChatStore.getState().clearConversation()
    await waitFor(() => expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy())
    fireEvent.click(screen.getByText('Что важнее для 1440p: процессор или видеокарта?'))
    expect(await screen.findByText(/Это демонстрационное сравнение/)).toBeTruthy()
    expect(screen.queryByText('Вариант сборки подготовлен')).toBeNull()
    expect(screen.queryByText('Посмотреть вариант')).toBeNull()
    await waitFor(() => expect(useAIChatStore.getState().pendingRunId).toBeNull())

    // 3. quiet workstation → its own build, not the gaming one
    useAIChatStore.getState().clearConversation()
    await waitFor(() => expect(screen.getByText('Чем помочь со сборкой?')).toBeTruthy())
    fireEvent.click(screen.getByText('Собери тихую конфигурацию для работы'))
    expect(await screen.findByText('Вариант тихой сборки подготовлен')).toBeTruthy()
    expect(screen.queryByText('Вариант сборки подготовлен')).toBeNull()
    expect(await screen.findByText('Demo CPU X16-7950')).toBeTruthy()
    expect(screen.getByText(/Demo SSD 2 TB NVMe Gen4/)).toBeTruthy()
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

    expect(await screen.findByText('Вариант сборки подготовлен', {}, { timeout: 4000 })).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Что сделали агенты')).toBeTruthy(), { timeout: 4000 })
  })

  it('renders the completed answer with the configuration, the agents and the demo products', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Подбери игровой ПК до 150 000 ₽ для 1440p')

    expect(await screen.findByText('Вариант сборки подготовлен')).toBeTruthy()
    expect(await screen.findByText(/Подобрала комплектующие в рамках бюджета/)).toBeTruthy()
    expect(screen.getByText('Процессор', { selector: 'dt' })).toBeTruthy()
    expect(screen.getByText('Проверена')).toBeTruthy()
    expect(await screen.findByText('Что сделали агенты')).toBeTruthy()
    expect(screen.getByText('Catalog Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Builder Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Value Agent - Завершено')).toBeTruthy()
    expect(screen.getByText('Подходящие комплектующие')).toBeTruthy()
    expect(screen.getByText('Demo GPU RTX-D 4070 Super')).toBeTruthy()
    expect(screen.getAllByText('Демонстрационные данные: цены, наличие и совместимость не проверяются.').length)
      .toBeGreaterThan(0)
  })

  it('lets the visitor fold the finished agent activity away and open it again', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')

    const heading = await screen.findByText('Что сделали агенты')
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
    await screen.findByText('Вариант сборки подготовлен')

    fireEvent.click(screen.getByLabelText('Очистить историю диалога'))
    expect(await screen.findByText('Очистить историю диалога?')).toBeTruthy()
    expect(useAIChatStore.getState().messages).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }))
    await waitFor(() => expect(useAIChatStore.getState().messages).toHaveLength(0))
    expect(await screen.findByText('Чем помочь со сборкой?')).toBeTruthy()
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

describe('PC Builder AI host — results never touch the builder', () => {
  it('opens the demonstration preview and leaves the builder store untouched', async () => {
    const builderBefore = JSON.stringify(useBuilderStore.getState())
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')
    await screen.findByText('Вариант сборки подготовлен')

    const trigger = screen.getByRole('button', { name: 'Посмотреть вариант' })
    fireEvent.click(trigger)

    expect(await screen.findByText('Демонстрационный вариант сборки')).toBeTruthy()
    expect(screen.getByText('Итого')).toBeTruthy()
    expect(
      screen.getByText('Применение подсказок ИИ к реальному конфигуратору появится после подключения backend.'),
    ).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(JSON.stringify(useBuilderStore.getState())).toBe(builderBefore)

    fireEvent.click(screen.getByRole('button', { name: 'Понятно' }))
    await waitFor(() => expect(screen.queryByText('Демонстрационный вариант сборки')).toBeNull())
    expect(JSON.stringify(useBuilderStore.getState())).toBe(builderBefore)
  })
})

describe('PC Builder AI host — launcher and focus behaviour', () => {
  it('shows only the robot icon, with an accessible name and tooltip', () => {
    renderHost()
    const button = launcher() as HTMLElement
    expect(button.textContent?.trim()).toBe('')
    expect(button.getAttribute('aria-label')).toBe('Открыть PC Builder AI')
    expect(button.getAttribute('title')).toBe('Открыть PC Builder AI')
    expect(button.querySelector('svg')).not.toBeNull()
  })

  it('does not steal the keyboard while a response streams and the preview is open', async () => {
    renderHost()
    openChat()
    await waitFor(() => expect(panel()).not.toBeNull())
    await sendMessage('Сборка')
    await screen.findByText('Вариант сборки подготовлен')

    fireEvent.click(screen.getByRole('button', { name: 'Посмотреть вариант' }))
    await screen.findByText('Демонстрационный вариант сборки')
    // The preview focuses itself once, when it appears.
    expect(document.activeElement?.className).toContain('pc-ai-preview')

    // Typing re-renders the panel: the keyboard must stay in the composer.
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
    await screen.findByText('Вариант сборки подготовлен')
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
