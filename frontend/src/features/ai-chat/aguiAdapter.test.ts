import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRunAbortedError, createAguiAdapter } from './aguiAdapter'
import type { AgentRunRequest, AgentUiEvent } from './types'

const baseRequest: AgentRunRequest = {
  runId: 'run-1',
  threadId: 'thread-1',
  prompt: 'Найди видеокарту',
  attachments: [],
  language: 'ru',
  history: [],
  draft: {
    slots: { cpu: 1, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null },
    editing_build_id: null,
  },
  previousSnapshot: {
    slots: { cpu: null, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null },
    editing_build_id: null,
  },
}

function sse(events: Array<Record<string, unknown>>): string {
  const withTs = events.map((event, index) => ({ timestamp: 1000 + index, ...event }))
  return withTs.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
}

function rawProduct() {
  return {
    product_id: 42,
    slug: 'gpu-42',
    name: 'Real GPU 42',
    category_slug: 'gpu',
    category_name: 'Видеокарта',
    product_type_name: 'Видеокарта',
    manufacturer_name: 'Brand',
    image_url: '/media/gpu-42.jpg',
    price_rub: '74990.00',
    short_specs: ['12 GB'],
    is_active: true,
    availability: 'in_stock',
    stock_quantity: 3,
    product_url: '/products/gpu-42',
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AG-UI adapter', () => {
  it('maps real AG-UI events to typed UI events and structured results', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        sse([
          { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1', protocolVersion: '1.0' },
          { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'delegate_to_catalog' },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"goal":"gpu"}' },
          { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
          {
            type: 'TOOL_CALL_RESULT',
            messageId: 'tool-1',
            toolCallId: 'call-1',
            content: JSON.stringify({ agent: 'catalog', products: [rawProduct()], notes: [], error: null }),
          },
          { type: 'TEXT_MESSAGE_START', messageId: 'msg-1', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'Нашёл ' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'подходящую видеокарту.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'msg-1' },
          { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(baseRequest, {
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    })

    expect(events[0]).toEqual({ type: 'run_started', runId: 'run-1' })
    expect(events).toContainEqual({
      type: 'activity_started',
      runId: 'run-1',
      activityId: 'run-1-call-1',
      agent: 'catalog',
    })
    expect(events).toContainEqual({
      type: 'activity_completed',
      runId: 'run-1',
      activityId: 'run-1-call-1',
    })
    const result = events.find((event) => event.type === 'result')
    expect(result && result.type === 'result' && result.result.kind === 'products').toBe(true)
    if (result && result.type === 'result' && result.result.kind === 'products') {
      const product = result.result.products[0]
      expect(product.productId).toBe(42)
      expect(product.name).toBe('Real GPU 42')
      expect(product.priceRub).toBe(74990)
      expect(product.imageUrl).toBe('/media/gpu-42.jpg')
      expect(product.productUrl).toBe('/products/gpu-42')
    }
    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.type === 'text_delta' ? event.delta : ''))
      .join('')
    expect(text).toBe('Нашёл подходящую видеокарту.')
    expect(events[events.length - 1]).toEqual({ type: 'run_finished', runId: 'run-1' })

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body.threadId).toBe('thread-1')
    expect(body.forwardedProps.draft.slots.cpu).toBe(1)
    expect(body.forwardedProps.previous_snapshot.slots.cpu).toBeNull()
    expect(body.forwardedProps.has_image_attachment).toBe(false)
  })

  it('produces no specialist activity and no product blocks for a text-only answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          sse([
            { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1', protocolVersion: '1.0' },
            { type: 'TEXT_MESSAGE_START', messageId: 'msg-1', role: 'assistant' },
            { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: 'PC Builder — магазин комплектующих.' },
            { type: 'TEXT_MESSAGE_END', messageId: 'msg-1' },
            { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    )
    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(
      { ...baseRequest, prompt: 'Что это за магазин?' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )
    expect(events.some((event) => event.type === 'activity_started')).toBe(false)
    expect(events.some((event) => event.type === 'result')).toBe(false)
    expect(events.some((event) => event.type === 'text_delta')).toBe(true)
  })

  it('marks an activity failed when a delegation result contains a typed error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          sse([
            { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1', protocolVersion: '1.0' },
            { type: 'TOOL_CALL_START', toolCallId: 'call-2', toolCallName: 'delegate_to_builder' },
            { type: 'TOOL_CALL_END', toolCallId: 'call-2' },
            {
              type: 'TOOL_CALL_RESULT',
              messageId: 'tool-2',
              toolCallId: 'call-2',
              content: JSON.stringify({ agent: 'builder', error: { kind: 'unauthorized', message: 'no' }, notes: [] }),
            },
            { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    )
    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(
      { ...baseRequest, prompt: 'Моя сохранённая сборка' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )
    expect(events).toContainEqual({
      type: 'activity_started',
      runId: 'run-1',
      activityId: 'run-1-call-2',
      agent: 'builder',
    })
    expect(events).toContainEqual({
      type: 'activity_failed',
      runId: 'run-1',
      activityId: 'run-1-call-2',
      errorKind: 'unauthorized',
    })
    expect(events.some((event) => event.type === 'result')).toBe(false)
  })

  it('removes the optimistic activity for a rejected duplicate delegation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          sse([
            { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1', protocolVersion: '1.0' },
            { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'delegate_to_catalog' },
            { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
            {
              type: 'TOOL_CALL_RESULT',
              messageId: 'tool-1',
              toolCallId: 'call-1',
              content: JSON.stringify({ agent: 'catalog', products: [], notes: [], error: null }),
            },
            { type: 'TOOL_CALL_START', toolCallId: 'call-2', toolCallName: 'delegate_to_catalog' },
            { type: 'TOOL_CALL_END', toolCallId: 'call-2' },
            {
              type: 'TOOL_CALL_RESULT',
              messageId: 'tool-2',
              toolCallId: 'call-2',
              content: JSON.stringify({
                agent: 'catalog',
                invoked: false,
                products: [],
                notes: [],
                error: { kind: 'rejected', message: 'Повторный вызов специалиста отклонён' },
              }),
            },
            { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1' },
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    )
    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(baseRequest, {
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    })
    expect(events).toContainEqual({
      type: 'activity_started',
      runId: 'run-1',
      activityId: 'run-1-call-2',
      agent: 'catalog',
    })
    expect(events).toContainEqual({
      type: 'activity_removed',
      runId: 'run-1',
      activityId: 'run-1-call-2',
    })
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: 'activity_failed',
        runId: 'run-1',
        activityId: 'run-1-call-2',
      }),
    )
    expect(events).toContainEqual({
      type: 'activity_completed',
      runId: 'run-1',
      activityId: 'run-1-call-1',
    })
  })

  it('maps HTTP 503 to an explicit unavailable failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(baseRequest, {
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    })
    expect(events.some((event) => event.type === 'run_failed')).toBe(true)
    const failed = events.find((event) => event.type === 'run_failed')
    expect(failed && failed.type === 'run_failed' && failed.errorKey).toBe('ai_chat.errors.unavailable')
  })

  it('cancels through the abort signal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          )
        }),
      ),
    )
    const controller = new AbortController()
    const events: AgentUiEvent[] = []
    const pending = createAguiAdapter().run(baseRequest, {
      signal: controller.signal,
      emit: (event) => events.push(event),
    })
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(AgentRunAbortedError)
    expect(events.some((event) => event.type === 'run_finished')).toBe(false)
  })
})
