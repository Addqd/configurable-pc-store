import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_BINARY_CONTENT_TYPE, createAguiAdapter } from './aguiAdapter'
import {
  getAttachmentFile,
  getAttachmentPreviewUrl,
  resetAttachmentRegistry,
  selectAttachmentFiles,
} from './attachments'
import type { AgentRunRequest, AgentUiEvent } from './types'

const sse = (events: Array<Record<string, unknown>>) =>
  events.map((event, index) => `data: ${JSON.stringify({ timestamp: 1000 + index, ...event })}\n\n`).join('')

const baseRequest = (overrides: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
  runId: 'run-img',
  threadId: 'thread-img',
  prompt: 'Найди похожую видеокарту в вашем магазине.',
  attachments: [],
  language: 'ru',
  history: [],
  ...overrides,
})

const okRun = () =>
  new Response(
    sse([
      { type: 'RUN_STARTED', threadId: 'thread-img', runId: 'run-img', protocolVersion: '1.0' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Готово' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      { type: 'RUN_FINISHED', threadId: 'thread-img', runId: 'run-img' },
    ]),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )

let created: string[] = []

beforeEach(() => {
  created = []
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${created.length}`
    created.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  resetAttachmentRegistry()
  vi.unstubAllGlobals()
})

describe('chat image transport', () => {
  it('keeps ordinary text-only requests on the JSON transport', async () => {
    const fetchMock = vi.fn(async () => okRun())
    vi.stubGlobal('fetch', fetchMock)
    await createAguiAdapter().run(baseRequest(), {
      signal: new AbortController().signal,
      emit: () => {},
    })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(typeof init.body).toBe('string')
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toContain('application/json')
    const payload = JSON.parse(String(init.body))
    expect(payload.forwardedProps.has_image_attachment).toBe(false)
  })

  it('sends one atomic binary image-and-chat request and clears the transient File', async () => {
    const imageBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
    const file = new File([imageBytes], 'gpu.png', { type: 'image/png' })
    const { items } = selectAttachmentFiles([file], 0)
    const attachment = items[0].attachment
    const fetchMock = vi.fn(async () => okRun())
    vi.stubGlobal('fetch', fetchMock)

    const events: AgentUiEvent[] = []
    await createAguiAdapter().run(baseRequest({ attachments: [attachment] }), {
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
    })

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toBe(AI_BINARY_CONTENT_TYPE)
    expect(init.body).toBeInstanceOf(Blob)

    const frame = new Uint8Array(await (init.body as Blob).arrayBuffer())
    const jsonLength = new DataView(frame.buffer).getUint32(0, false)
    const jsonBytes = frame.slice(4, 4 + jsonLength)
    const json = JSON.parse(new TextDecoder().decode(jsonBytes))
    expect(json.forwardedProps.has_image_attachment).toBe(true)
    expect(json.messages[json.messages.length - 1].content).toBe(
      'Найди похожую видеокарту в вашем магазине.',
    )
    // The image bytes follow the JSON frame byte-for-byte.
    expect(Array.from(frame.slice(4 + jsonLength))).toEqual(Array.from(imageBytes))

    // Processing finished: the binary reference is cleared, the preview stays
    // for the already sent message.
    expect(getAttachmentFile(attachment.id)).toBeNull()
    expect(getAttachmentPreviewUrl(attachment.id)).toBe('blob:test/0')
    expect(events[events.length - 1]).toEqual({ type: 'run_finished', runId: 'run-img' })
  })

  it('never claims image support from metadata without an actual File', async () => {
    const fetchMock = vi.fn(async () => okRun())
    vi.stubGlobal('fetch', fetchMock)
    await createAguiAdapter().run(
      baseRequest({
        attachments: [
          { id: 'attachment-ghost', kind: 'image', name: 'ghost.png', size: 10, mimeType: 'image/png' },
        ],
      }),
      { signal: new AbortController().signal, emit: () => {} },
    )
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(typeof init.body).toBe('string')
    const json = JSON.parse(String(init.body))
    expect(json.forwardedProps.has_image_attachment).toBe(false)
  })
})
