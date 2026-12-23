import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AI_CHAT_LIMITS,
  AI_CHAT_STORAGE_KEY,
  resetAIChatStore,
  setAgentAdapter,
  useAIChatStore,
} from './aiChatStore'
import { createMockAgentAdapter } from './mockAdapter'
import { resetAttachmentRegistry } from './attachments'
import type { AgentAdapter, AgentRunContext, AgentRunRequest } from './types'

/** Adapter driven by the test: it emits exactly what the case needs. */
function scriptedAdapter(run: (request: AgentRunRequest, context: AgentRunContext) => Promise<void>): AgentAdapter {
  return { id: 'test-adapter', run }
}

async function flush() {
  await vi.waitFor(() => expect(useAIChatStore.getState().pendingRunId).toBeNull())
}

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  useAIChatStore.getState().hydrateFor('guest', null)
})

afterEach(() => {
  resetAIChatStore()
  resetAttachmentRegistry()
  sessionStorage.clear()
})

describe('AI chat store — one run at a time', () => {
  it('creates the user message and one pending assistant message, and refuses a second run', async () => {
    let release!: () => void
    setAgentAdapter(
      scriptedAdapter(async (request, { emit }) => {
        emit({ type: 'run_started', runId: request.runId, agents: ['catalog'] })
        await new Promise<void>((resolve) => {
          release = resolve
        })
        emit({ type: 'run_finished', runId: request.runId })
      }),
    )

    const runId = useAIChatStore.getState().send({ text: '  Подбери ПК  ' })
    expect(runId).not.toBeNull()
    const state = useAIChatStore.getState()
    expect(state.pendingRunId).toBe(runId)
    expect(state.messages).toHaveLength(2)
    expect(state.messages[0]).toMatchObject({ role: 'user', text: 'Подбери ПК' })
    expect(state.messages[1]).toMatchObject({ role: 'assistant', status: 'pending' })

    // A second send while the first response is running is refused.
    expect(useAIChatStore.getState().send({ text: 'Ещё вопрос' })).toBeNull()
    expect(useAIChatStore.getState().messages).toHaveLength(2)

    release()
    await flush()
    expect(useAIChatStore.getState().messages[1].status).toBe('complete')
  })

  it('ignores an empty message and one made only of whitespace', () => {
    expect(useAIChatStore.getState().send({ text: '   ' })).toBeNull()
    expect(useAIChatStore.getState().messages).toHaveLength(0)
  })

  it('reduces the agent events into chronological activities and results', async () => {
    setAgentAdapter(
      scriptedAdapter(async (request, { emit }) => {
        const { runId } = request
        emit({ type: 'run_started', runId, agents: ['catalog', 'builder', 'value'] })
        emit({ type: 'activity_started', runId, activityId: `${runId}-catalog`, agent: 'catalog' })
        emit({ type: 'activity_completed', runId, activityId: `${runId}-catalog` })
        emit({ type: 'activity_started', runId, activityId: `${runId}-builder`, agent: 'builder' })
        emit({ type: 'activity_completed', runId, activityId: `${runId}-builder` })
        emit({ type: 'text_delta', runId, delta: 'Готово. ' })
        emit({ type: 'text_delta', runId, delta: 'Вариант ниже.' })
        emit({ type: 'result', runId, result: { kind: 'products', id: 'p1', products: [] } })
        emit({ type: 'run_finished', runId })
      }),
    )

    useAIChatStore.getState().send({ text: 'Собери ПК' })
    await flush()

    const assistant = useAIChatStore.getState().messages[1]
    expect(assistant.activities.map((activity) => [activity.agent, activity.state])).toEqual([
      ['catalog', 'completed'],
      ['builder', 'completed'],
      ['value', 'pending'],
    ])
    expect(assistant.text).toBe('Готово. Вариант ниже.')
    expect(assistant.results).toHaveLength(1)
    expect(assistant.status).toBe('complete')
  })

  it('marks the answer as failed when the adapter throws, and keeps the failed activity', async () => {
    setAgentAdapter(
      scriptedAdapter(async (request, { emit }) => {
        const { runId } = request
        emit({ type: 'run_started', runId, agents: ['catalog'] })
        emit({ type: 'activity_started', runId, activityId: `${runId}-catalog`, agent: 'catalog' })
        throw new Error('transport exploded')
      }),
    )

    useAIChatStore.getState().send({ text: 'Собери ПК' })
    await flush()

    const assistant = useAIChatStore.getState().messages[1]
    expect(assistant.status).toBe('failed')
    expect(assistant.errorKey).toBe('ai_chat.errors.failed')
    expect(assistant.activities[0].state).toBe('failed')
  })

  it('cancels the run in flight and ignores everything the adapter emits afterwards', async () => {
    const late: { emit: (() => void) | null } = { emit: null }
    setAgentAdapter(
      scriptedAdapter(async (request, { emit, signal }) => {
        const { runId } = request
        emit({ type: 'run_started', runId, agents: ['catalog', 'builder'] })
        emit({ type: 'activity_started', runId, activityId: `${runId}-catalog`, agent: 'catalog' })
        late.emit = () => {
          emit({ type: 'text_delta', runId, delta: 'устаревший текст' })
          emit({ type: 'run_finished', runId })
        }
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      }),
    )

    const runId = useAIChatStore.getState().send({ text: 'Собери ПК' })!
    useAIChatStore.getState().cancelRun()

    const cancelled = useAIChatStore.getState()
    expect(cancelled.pendingRunId).toBeNull()
    expect(cancelled.messages[1].status).toBe('cancelled')
    expect(cancelled.messages[1].activities[0].state).toBe('pending')

    late.emit?.()
    const after = useAIChatStore.getState()
    expect(after.messages[1].text).toBe('')
    expect(after.messages[1].status).toBe('cancelled')
    expect(after.messages).toHaveLength(2)
    expect(runId).not.toBeNull()
  })

  it('never appends an event of a finished run to a newer conversation', async () => {
    setAgentAdapter(
      scriptedAdapter(async (request, { emit }) => {
        const { runId } = request
        emit({ type: 'run_started', runId, agents: ['catalog'] })
        emit({ type: 'run_finished', runId })
      }),
    )

    const runId = useAIChatStore.getState().send({ text: 'Первый' })!
    await flush()
    useAIChatStore.getState().clearConversation()
    useAIChatStore.getState().send({ text: 'Второй' })

    // A late event of the finished run must not touch the new conversation.
    useAIChatStore.getState().applyEvent({ type: 'text_delta', runId, delta: 'чужой текст' })
    const messages = useAIChatStore.getState().messages
    expect(messages).toHaveLength(2)
    expect(messages.every((message) => !message.text.includes('чужой текст'))).toBe(true)
  })
})

describe('AI chat store — session and account isolation', () => {
  const adapter = createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 })

  it('keeps the conversation of one account away from a guest and from another account', async () => {
    setAgentAdapter(adapter)
    useAIChatStore.getState().hydrateFor('authenticated', 'account-a')
    useAIChatStore.getState().send({ text: 'Сборка для A' })
    await flush()
    expect(useAIChatStore.getState().messages).toHaveLength(2)

    // The guest of the same tab sees nothing of account A.
    useAIChatStore.getState().hydrateFor('guest', null)
    expect(useAIChatStore.getState().messages).toHaveLength(0)
    expect(sessionStorage.getItem(AI_CHAT_STORAGE_KEY)).toBeNull()

    // Another account sees nothing either.
    useAIChatStore.getState().hydrateFor('authenticated', 'account-b')
    expect(useAIChatStore.getState().messages).toHaveLength(0)
  })

  it('restores the conversation of the same owner after a reload', async () => {
    setAgentAdapter(adapter)
    useAIChatStore.getState().hydrateFor('authenticated', 'account-a')
    useAIChatStore.getState().send({ text: 'Сборка для A' })
    await flush()
    useAIChatStore.getState().setDraft('черновик')

    // Simulate a reload: the module state is rebuilt, storage is not.
    const snapshot = sessionStorage.getItem(AI_CHAT_STORAGE_KEY)
    expect(snapshot).not.toBeNull()
    resetAIChatStore()
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, snapshot as string)

    useAIChatStore.getState().hydrateFor('authenticated', 'account-a')
    const restored = useAIChatStore.getState()
    expect(restored.messages).toHaveLength(2)
    expect(restored.messages[1].status).toBe('complete')
    expect(restored.draft).toBe('черновик')
  })

  it('shows nothing while the session phase is still being resolved', () => {
    resetAIChatStore()
    sessionStorage.setItem(
      AI_CHAT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        ownerAccountId: 'account-a',
        threadId: 'thread-1',
        draft: 'черновик',
        messages: [],
      }),
    )

    useAIChatStore.getState().hydrateFor('restoring', null)
    expect(useAIChatStore.getState().ready).toBe(false)
    expect(useAIChatStore.getState().messages).toHaveLength(0)
    expect(useAIChatStore.getState().draft).toBe('')
    // The stored snapshot of the unresolved owner is not destroyed.
    expect(sessionStorage.getItem(AI_CHAT_STORAGE_KEY)).not.toBeNull()
  })

  it('hides an account conversation when the session cannot be verified, and keeps the snapshot', () => {
    resetAIChatStore()
    sessionStorage.setItem(
      AI_CHAT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        ownerAccountId: 'account-a',
        threadId: 'thread-1',
        draft: '',
        messages: [],
      }),
    )

    useAIChatStore.getState().hydrateFor('unavailable', null)
    expect(useAIChatStore.getState().messages).toHaveLength(0)
    expect(sessionStorage.getItem(AI_CHAT_STORAGE_KEY)).not.toBeNull()
  })

  it('never overwrites a stored account conversation while the session is unverified', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 }))
    useAIChatStore.getState().hydrateFor('authenticated', 'account-a')
    useAIChatStore.getState().send({ text: 'Разговор аккаунта A' })
    await flush()
    const storedBefore = sessionStorage.getItem(AI_CHAT_STORAGE_KEY)
    expect(storedBefore).toContain('Разговор аккаунта A')

    // Reload while the server cannot answer: the phase is `unavailable`.
    resetAIChatStore()
    // `resetAIChatStore` restores the default adapter, so the fast one is bound again.
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 }))
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, storedBefore as string)
    useAIChatStore.getState().hydrateFor('unavailable', null)
    expect(useAIChatStore.getState().sessionVerified).toBe(false)

    // The visitor can still use the assistant, but nothing may be persisted.
    useAIChatStore.getState().send({ text: 'Гостевое сообщение' })
    await flush()
    useAIChatStore.getState().setDraft('черновик')
    expect(sessionStorage.getItem(AI_CHAT_STORAGE_KEY)).toBe(storedBefore)

    // Once the session is verified again, the original conversation is restored.
    useAIChatStore.getState().hydrateFor('authenticated', 'account-a')
    expect(useAIChatStore.getState().messages.map((message) => message.text)).toContain(
      'Разговор аккаунта A',
    )
  })

  it('reports an interrupted response as cancelled after a reload', () => {
    resetAIChatStore()
    sessionStorage.setItem(
      AI_CHAT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        ownerAccountId: null,
        threadId: 'thread-1',
        draft: '',
        messages: [
          {
            id: 'run-1',
            role: 'assistant',
            createdAt: 1,
            text: '',
            attachments: [],
            activities: [{ id: 'run-1-catalog', agent: 'catalog', state: 'running' }],
            results: [],
            status: 'pending',
            activitiesOpen: true,
          },
        ],
      }),
    )

    useAIChatStore.getState().hydrateFor('guest', null)
    const restored = useAIChatStore.getState()
    expect(restored.messages[0].status).toBe('cancelled')
    expect(restored.messages[0].activities[0].state).toBe('pending')
    expect(restored.pendingRunId).toBeNull()
  })

  it('drops a corrupt or tampered snapshot instead of rendering it', () => {
    resetAIChatStore()
    sessionStorage.setItem(
      AI_CHAT_STORAGE_KEY,
      JSON.stringify({ version: 1, ownerAccountId: null, messages: [{ id: 1, role: 'evil' }] }),
    )

    useAIChatStore.getState().hydrateFor('guest', null)
    expect(useAIChatStore.getState().messages).toHaveLength(0)
    expect(sessionStorage.getItem(AI_CHAT_STORAGE_KEY)).toBeNull()

    resetAIChatStore()
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, 'not-json')
    useAIChatStore.getState().hydrateFor('guest', null)
    expect(useAIChatStore.getState().messages).toHaveLength(0)
  })

  it('persists attachment metadata only — never a file, an object URL or a data URL', async () => {
    setAgentAdapter(adapter)
    useAIChatStore.getState().send({
      text: 'Смотри вложение',
      attachments: [
        { id: 'attachment-1', kind: 'image', name: 'photo.png', size: 1200, mimeType: 'image/png' },
      ],
    })
    await flush()

    const raw = sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? ''
    expect(raw).toContain('photo.png')
    expect(raw).not.toContain('blob:')
    expect(raw).not.toContain('data:image')
  })

  it('clears the conversation, the draft and the stored snapshot on request', async () => {
    setAgentAdapter(adapter)
    useAIChatStore.getState().send({ text: 'Сборка' })
    await flush()
    useAIChatStore.getState().setDraft('черновик')

    useAIChatStore.getState().clearConversation()
    const cleared = useAIChatStore.getState()
    expect(cleared.messages).toHaveLength(0)
    expect(cleared.draft).toBe('')
    expect(cleared.pendingRunId).toBeNull()
    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}')
    expect(stored.messages).toHaveLength(0)
    expect(stored.draft).toBe('')
  })
})

describe('AI chat store — persistence limits', () => {
  it('truncates the draft to the persisted limit instead of storing an unreadable one', () => {
    useAIChatStore.getState().setDraft('я'.repeat(AI_CHAT_LIMITS.draft + 500))
    expect(useAIChatStore.getState().draft).toHaveLength(AI_CHAT_LIMITS.draft)

    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}')
    expect(stored.draft).toHaveLength(AI_CHAT_LIMITS.draft)

    // The snapshot the store wrote is one the store can read back.
    resetAIChatStore()
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(stored))
    useAIChatStore.getState().hydrateFor('guest', null)
    expect(useAIChatStore.getState().draft).toHaveLength(AI_CHAT_LIMITS.draft)
  })

  it('keeps the message list inside the limit and keeps whole turns', async () => {
    // A minimal adapter: this case is about the list limit, not about streaming.
    setAgentAdapter({
      id: 'minimal',
      run: async (request, { emit }) => {
        emit({ type: 'run_started', runId: request.runId, agents: ['catalog'] })
        emit({ type: 'run_finished', runId: request.runId })
      },
    })
    /** Drains the zero-delay run of the last send. */
    const settle = async () => {
      for (let tick = 0; tick < 200 && useAIChatStore.getState().pendingRunId !== null; tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }

    const turns = AI_CHAT_LIMITS.messages / 2 + 3
    for (let index = 0; index < turns; index += 1) {
      useAIChatStore.getState().send({ text: `Сообщение ${index}` })
      await settle()
    }

    const messages = useAIChatStore.getState().messages
    expect(messages).toHaveLength(AI_CHAT_LIMITS.messages)
    // Whole turns are dropped, so the list still starts with a user message.
    expect(messages[0].role).toBe('user')
    expect(messages[0].text).toBe('Сообщение 3')

    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}')
    expect(stored.messages).toHaveLength(AI_CHAT_LIMITS.messages)

    resetAIChatStore()
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(stored))
    useAIChatStore.getState().hydrateFor('guest', null)
    expect(useAIChatStore.getState().messages).toHaveLength(AI_CHAT_LIMITS.messages)
  })

  it('caps a streamed answer at the persisted text limit', async () => {
    setAgentAdapter({
      id: 'long-answer',
      run: async (request, { emit }) => {
        emit({ type: 'run_started', runId: request.runId, agents: [] })
        emit({ type: 'text_delta', runId: request.runId, delta: 'а'.repeat(AI_CHAT_LIMITS.messageText + 100) })
        emit({ type: 'run_finished', runId: request.runId })
      },
    })
    useAIChatStore.getState().send({ text: 'Длинный ответ' })
    await flush()

    expect(useAIChatStore.getState().messages[1].text).toHaveLength(AI_CHAT_LIMITS.messageText)
    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}')
    expect(stored.messages[1].text).toHaveLength(AI_CHAT_LIMITS.messageText)
  })

  it('caps results and activities of one message at their limits', async () => {
    setAgentAdapter({
      id: 'many-results',
      run: async (request, { emit }) => {
        const { runId } = request
        emit({
          type: 'run_started',
          runId,
          agents: Array.from({ length: AI_CHAT_LIMITS.activities + 5 }, () => 'catalog' as const),
        })
        for (let index = 0; index < AI_CHAT_LIMITS.results + 4; index += 1) {
          emit({ type: 'result', runId, result: { kind: 'products', id: `p-${index}`, products: [] } })
        }
        emit({ type: 'run_finished', runId })
      },
    })
    useAIChatStore.getState().send({ text: 'Много результатов' })
    await flush()

    const assistant = useAIChatStore.getState().messages[1]
    expect(assistant.activities).toHaveLength(AI_CHAT_LIMITS.activities)
    expect(assistant.results).toHaveLength(AI_CHAT_LIMITS.results)
    const stored = JSON.parse(sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? '{}')
    expect(stored.messages[1].activities).toHaveLength(AI_CHAT_LIMITS.activities)
    expect(stored.messages[1].results).toHaveLength(AI_CHAT_LIMITS.results)
  })
})

describe('AI chat store — presentation state', () => {
  it('moves between the three modes', () => {
    const store = useAIChatStore.getState()
    expect(store.mode).toBe('closed')
    store.open()
    expect(useAIChatStore.getState().mode).toBe('compact')
    useAIChatStore.getState().expand()
    expect(useAIChatStore.getState().mode).toBe('expanded')
    useAIChatStore.getState().collapse()
    expect(useAIChatStore.getState().mode).toBe('compact')
    useAIChatStore.getState().close()
    expect(useAIChatStore.getState().mode).toBe('closed')
  })

  it('toggles the activity section of one message', async () => {
    setAgentAdapter(createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 }))
    useAIChatStore.getState().send({ text: 'Сборка' })
    await flush()
    const messageId = useAIChatStore.getState().messages[1].id
    expect(useAIChatStore.getState().messages[1].activitiesOpen).toBe(true)

    useAIChatStore.getState().toggleActivities(messageId)
    expect(useAIChatStore.getState().messages[1].activitiesOpen).toBe(false)
    useAIChatStore.getState().toggleActivities(messageId)
    expect(useAIChatStore.getState().messages[1].activitiesOpen).toBe(true)
  })

  it('does not send anything before the session has resolved', () => {
    useAIChatStore.getState().hydrateFor('restoring', null)
    expect(useAIChatStore.getState().send({ text: 'Сборка' })).toBeNull()
  })
})

describe('AI chat store — rejected delegation activity', () => {
  it('removes a rejected duplicate activity without adding a second failure row', async () => {
    setAgentAdapter(
      scriptedAdapter(async (request, { emit }) => {
        emit({ type: 'run_started', runId: request.runId })
        emit({ type: 'activity_started', runId: request.runId, activityId: 'a1', agent: 'catalog' })
        emit({ type: 'activity_failed', runId: request.runId, activityId: 'a1' })
        emit({ type: 'activity_started', runId: request.runId, activityId: 'a2', agent: 'catalog' })
        emit({ type: 'activity_removed', runId: request.runId, activityId: 'a2' })
        emit({ type: 'text_delta', runId: request.runId, delta: 'Готово' })
        emit({ type: 'run_finished', runId: request.runId })
      }),
    )
    useAIChatStore.getState().send({ text: 'найди видеокарту' })
    await flush()
    expect(useAIChatStore.getState().messages[1].activities).toEqual([
      { id: 'a1', agent: 'catalog', state: 'failed' },
    ])
    expect(useAIChatStore.getState().messages[1].text).toBe('Готово')
  })
})
