import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAccessToken } from '../../../api/transport'
import {
  getAttachmentFile,
  resetAttachmentRegistry,
  selectAttachmentFiles,
} from '../attachments'
import {
  AdminChatError,
  streamAdminChat,
  type ChatRequestBody,
} from './adminApi'
import { useAdminChatStore } from './adminChatStore'

const ADMIN_AI_BINARY_CONTENT_TYPE = 'application/vnd.pcbuilder.admin-ai+bin'

const sseResponse = () =>
  new Response('data: {"type":"RUN_FINISHED"}\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })

function decodeBinaryFrame(body: unknown) {
  expect(body).toBeInstanceOf(Uint8Array)
  const frame = body as Uint8Array
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const jsonLength = view.getUint32(0, false)
  const metadataBytes = frame.slice(4, 4 + jsonLength)
  const metadata = JSON.parse(new TextDecoder().decode(metadataBytes)) as {
    forwardedProps: Record<string, unknown>
    files?: Array<{ filename: string; size: number }>
    messages: Array<{ role: string; content: string }>
  }
  return { frame, metadata, jsonLength }
}

function makeImageFile(name = 'gpu.png') {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])
  return { bytes, file: new File([bytes], name, { type: 'image/png' }) }
}

async function attachmentPayload(file: File) {
  return {
    attachment: selectAttachmentFiles([file], 0).items[0].attachment,
    payload: {
      filename: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    },
  }
}

beforeEach(() => {
  setAccessToken('test-access-token')
})

afterEach(() => {
  setAccessToken(null)
  useAdminChatStore.getState().reset()
  resetAttachmentRegistry()
  vi.unstubAllGlobals()
})

describe('BAO admin chat request serialization', () => {
  it('serializes purpose, context and locale into an ordinary JSON request', async () => {
    const fetchMock = vi.fn(async () => sseResponse())
    vi.stubGlobal('fetch', fetchMock)
    const body: ChatRequestBody = {
      text: 'Покажи продажи',
      runId: 'run-json',
      threadId: 'thread-json',
      history: [{ role: 'assistant', content: 'Готово' }],
      context: { page: '/admin/analytics' },
      locale: 'ru',
      purpose: 'search',
      attachments: [],
    }
    await streamAdminChat(body, new AbortController().signal, () => {})

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/admin/ai/chat')
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toContain('application/json')
    expect(headers.get('authorization')).toBe('Bearer test-access-token')
    expect(typeof init.body).toBe('string')
    const payload = JSON.parse(String(init.body)) as {
      forwardedProps: { context: unknown; locale: string; purpose: string }
    }
    expect(payload.forwardedProps).toEqual({
      context: { page: '/admin/analytics' },
      locale: 'ru',
      purpose: 'search',
    })
  })

  it('serializes purpose into binary attachment metadata and preserves image bytes and size', async () => {
    const fetchMock = vi.fn(async () => sseResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { bytes, file } = makeImageFile('case.png')
    const { attachment, payload } = await attachmentPayload(file)

    const body: ChatRequestBody = {
      text: 'Добавь это фото к товару',
      runId: 'run-binary',
      threadId: 'thread-binary',
      history: [],
      context: { page: '/admin/products' },
      locale: 'en',
      purpose: 'publish',
      attachments: [payload],
    }
    await streamAdminChat(body, new AbortController().signal, () => {})

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toBe(ADMIN_AI_BINARY_CONTENT_TYPE)
    expect(headers.get('authorization')).toBe('Bearer test-access-token')

    const { frame, metadata, jsonLength } = decodeBinaryFrame(init.body)
    expect(metadata.forwardedProps).toEqual({
      context: { page: '/admin/products' },
      locale: 'en',
      purpose: 'publish',
    })
    expect(metadata.files).toEqual([{ filename: 'case.png', size: bytes.byteLength }])
    const trailing = Array.from(frame.slice(4 + jsonLength))
    expect(trailing).toEqual(Array.from(bytes))
    expect(metadata.messages[metadata.messages.length - 1].content).toBe(
      'Добавь это фото к товару',
    )
    expect(getAttachmentFile(attachment.id)).not.toBeNull()
  })

  it('reaches the transport with purpose publish for an explicit product photo request', async () => {
    const fetchMock = vi.fn(async () => sseResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { bytes, file } = makeImageFile('publish.png')
    const { attachment } = await attachmentPayload(file)

    useAdminChatStore.getState().send({
      text: 'Добавь это фото к товару',
      page: '/admin/products/42/edit',
      attachments: [attachment],
    })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const { frame, metadata, jsonLength } = decodeBinaryFrame(init.body)
    expect(metadata.forwardedProps.purpose).toBe('publish')
    expect(metadata.forwardedProps.context).toEqual({ page: '/admin/products/42/edit' })
    expect(metadata.files?.[0].size).toBe(bytes.byteLength)
    expect(Array.from(frame.slice(4 + jsonLength))).toEqual(Array.from(bytes))
    // Composer clears and the transient binary reference is released after send.
    expect(getAttachmentFile(attachment.id)).toBeNull()
  })

  it('reaches the transport with purpose search for image recognition requests', async () => {
    const fetchMock = vi.fn(async () => sseResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { file } = makeImageFile('search.png')
    const { attachment } = await attachmentPayload(file)

    useAdminChatStore.getState().send({
      text: 'Find the product by this photo',
      page: '/admin/products',
      attachments: [attachment],
    })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const { metadata } = decodeBinaryFrame(init.body)
    expect(metadata.forwardedProps.purpose).toBe('search')
  })

  it('still reports HTTP failures from the protected transport', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    )
    await expect(
      streamAdminChat(
        {
          text: 'ты кто',
          runId: 'run-fail',
          threadId: 'thread-fail',
          history: [],
          context: {},
          locale: 'ru',
          purpose: 'search',
          attachments: [],
        },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toEqual(new AdminChatError('forbidden', 403))
  })

  it('keeps the machine code of an attachment capacity refusal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 'ai_attachment_quota_exceeded',
              detail: 'Attachment quota exceeded',
            }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    )
    await expect(
      streamAdminChat(
        {
          text: 'Добавь это фото к товару',
          runId: 'run-quota',
          threadId: 'thread-quota',
          history: [],
          context: {},
          locale: 'ru',
          purpose: 'publish',
          attachments: [],
        },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toEqual(new AdminChatError('ai_attachment_quota_exceeded', 429))
  })

  it('presents owner quota and process capacity refusals with dedicated messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code: 'ai_attachment_quota_exceeded', detail: 'quota' }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    )
    useAdminChatStore.getState().send({ text: 'Добавь это фото к товару' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    expect(useAdminChatStore.getState().messages[1].errorKey).toBe(
      'admin.ai.errorAttachmentQuota',
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: 'ai_attachment_capacity_exhausted',
              detail: 'capacity',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    )
    useAdminChatStore.getState().send({ text: 'Покажи продажи' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const messages = useAdminChatStore.getState().messages
    expect(messages[messages.length - 1].errorKey).toBe('admin.ai.errorServiceBusy')

    // The existing run-capacity refusal keeps its own message.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code: 'ai_capacity_exceeded', detail: 'busy' }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    )
    useAdminChatStore.getState().send({ text: 'Покажи продажи' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const finalMessages = useAdminChatStore.getState().messages
    expect(finalMessages[finalMessages.length - 1].errorKey).toBe('admin.ai.errorBusy')
  })
})
