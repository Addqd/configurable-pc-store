import { afterEach, describe, expect, it, vi } from 'vitest'

const streamMock = vi.fn()
const applyMock = vi.fn()
const undoMock = vi.fn()
const discardMock = vi.fn()
const stateMock = vi.fn()

vi.mock('./adminApi', async () => {
  const actual = await vi.importActual<typeof import('./adminApi')>('./adminApi')
  return {
    ...actual,
    streamAdminChat: (...args: unknown[]) => streamMock(...args),
    applyProposal: (...args: unknown[]) => applyMock(...args),
    undoProposal: (...args: unknown[]) => undoMock(...args),
    discardProposal: (...args: unknown[]) => discardMock(...args),
    fetchProposalState: (...args: unknown[]) => stateMock(...args),
  }
})

import { AdminChatError } from './adminApi'
import { resolveAttachmentPurpose, useAdminChatStore } from './adminChatStore'
import { getAttachmentFile, resetAttachmentRegistry, selectAttachmentFiles } from '../attachments'

const proposal = {
  kind: 'proposal' as const,
  block_id: 'proposal_1',
  proposal_id: 'bao_1',
  revision: 1,
  state: 'ready' as const,
  operation: 'product.update',
  target: { kind: 'product' as const, title: 'SSD', product_id: 42, review_id: null, product_ids: [42] },
  changes: [{ field: 'price', label: 'Цена', before: '12990.00', after: '11990.00', unit: '₽' }],
  allowed_actions: ['apply' as const, 'discard' as const],
  note: null,
  expires_at: null,
  result_product_id: null,
  result_review_id: null,
  applied_count: null,
  conflict_count: null,
}

function reset() {
  useAdminChatStore.getState().reset()
}

afterEach(() => {
  reset()
  resetAttachmentRegistry()
  streamMock.mockReset()
  applyMock.mockReset()
  undoMock.mockReset()
  discardMock.mockReset()
  stateMock.mockReset()
})

describe('BAO administrative chat store', () => {
  it('streams text and structured blocks into one assistant message', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'TEXT_MESSAGE_CONTENT', delta: 'Подготовила изменения.' })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену до 11 990 ₽', page: '/admin/products' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const messages = useAdminChatStore.getState().messages
    expect(messages).toHaveLength(2)
    const assistant = messages[1]
    expect(assistant.status).toBe('complete')
    expect(assistant.text).toContain('Подготовила изменения.')
    expect(assistant.activities[0]).toMatchObject({ agent: 'editor', state: 'completed' })
    const block = assistant.blocks[0]
    expect(block.kind).toBe('proposal')
    expect(useAdminChatStore.getState().draft).toBe('')
  })

  it('applies a proposal through the protected endpoint with a fresh transition id', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    applyMock.mockResolvedValue({
      proposal: { ...proposal, state: 'applied', revision: 2, allowed_actions: ['undo'] },
      duplicate: false,
      invalidated: ['admin_products'],
    })
    await useAdminChatStore.getState().applyBlock('bao_1')
    expect(applyMock).toHaveBeenCalledTimes(1)
    const [proposalId, transitionId, revision] = applyMock.mock.calls[0]
    expect(proposalId).toBe('bao_1')
    expect(String(transitionId)).toMatch(/^tr-/)
    expect(revision).toBe(1)
    const updated = useAdminChatStore.getState().messages[1].blocks[0]
    expect(updated.kind === 'proposal' && updated.state).toBe('applied')
  })

  it('marks the card as a conflict only when the server reports a real conflict', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    applyMock.mockRejectedValue(new AdminChatError('conflict', 409))
    await useAdminChatStore.getState().applyBlock('bao_1')
    const updated = useAdminChatStore.getState().messages[1].blocks[0]
    expect(updated.kind === 'proposal' && updated.state).toBe('conflict')
    expect(useAdminChatStore.getState().pendingProposalId).toBeNull()
  })

  it('does not turn an unrelated transition failure into a conflict', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    applyMock.mockRejectedValue(new AdminChatError('failed', 500))
    await useAdminChatStore.getState().applyBlock('bao_1')
    const message = useAdminChatStore.getState().messages[1]
    expect(message.blocks[0].kind === 'proposal' && message.blocks[0].state).toBe('ready')
    expect(message.errorKey).toBe('admin.ai.error')
    expect(useAdminChatStore.getState().pendingProposalId).toBeNull()
  })

  it('reuses the transition id when the same unresolved network operation is retried', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())

    // The response is lost: the write may have happened, so the retry must reuse
    // the original transition key instead of creating a second change.
    applyMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useAdminChatStore.getState().applyBlock('bao_1')
    applyMock.mockResolvedValueOnce({
      proposal: { ...proposal, state: 'applied', revision: 2, allowed_actions: ['undo'] },
      duplicate: false,
      invalidated: ['admin_products'],
    })
    await useAdminChatStore.getState().applyBlock('bao_1')

    const first = applyMock.mock.calls[0][1]
    const second = applyMock.mock.calls[1][1]
    expect(second).toBe(first)

    // A fresh action after a confirmed result gets a new key.
    applyMock.mockResolvedValueOnce({
      proposal: { ...proposal, state: 'undone', revision: 3, allowed_actions: ['apply'] },
      duplicate: false,
      invalidated: [],
    })
    undoMock.mockResolvedValueOnce({
      proposal: { ...proposal, state: 'undone', revision: 3, allowed_actions: ['apply'] },
      duplicate: false,
      invalidated: [],
    })
    await useAdminChatStore.getState().undoBlock('bao_1')
    expect(undoMock).toHaveBeenCalledTimes(1)
  })

  it('delivers navigation tool results that produce no specialist activity row', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({
        type: 'TOOL_CALL_START',
        toolCallId: 'nav1',
        toolCallName: 'prepare_admin_navigation',
      })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'nav1',
        content: JSON.stringify({
          status: 'ok',
          data: {
            destination: 'reviews',
            label_key: 'admin.ai.open_reviews',
            params: { has_reply: 'false', page: 1 },
            state: 'ready',
          },
        }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Покажи отзывы без ответа' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const assistant = useAdminChatStore.getState().messages[1]
    expect(assistant.activities).toHaveLength(0)
    expect(assistant.blocks[0]).toMatchObject({
      kind: 'navigation',
      destination: 'reviews',
      state: 'ready',
    })
  })

  it('marks a specialist failure as failed instead of completed', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_analysis' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'unavailable', warnings: ['specialist_failed'] }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Покажи продажи' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const assistant = useAdminChatStore.getState().messages[1]
    expect(assistant.activities[0]).toMatchObject({ agent: 'analysis', state: 'failed' })
    expect(assistant.errorKey).toBe('admin.ai.errorSpecialist')
  })

  it('reports a stream that closes without a terminal event', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TEXT_MESSAGE_CONTENT', delta: 'Начала отвечать' })
    })
    useAdminChatStore.getState().send({ text: 'ты кто' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const assistant = useAdminChatStore.getState().messages[1]
    expect(assistant.status).toBe('failed')
    expect(assistant.errorKey).toBe('admin.ai.errorStream')
    expect(assistant.retryable).toBe(true)
  })

  it('classifies capacity and permission failures of the chat request', async () => {
    streamMock.mockRejectedValueOnce(new AdminChatError('busy', 429))
    useAdminChatStore.getState().send({ text: 'Покажи продажи' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    expect(useAdminChatStore.getState().messages[1].errorKey).toBe('admin.ai.errorLimit')

    streamMock.mockRejectedValueOnce(new AdminChatError('forbidden', 403))
    useAdminChatStore.getState().send({ text: 'Покажи продажи' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const messages = useAdminChatStore.getState().messages
    expect(messages[messages.length - 1].errorKey).toBe('admin.ai.errorForbidden')
  })

  it('states the attachment purpose explicitly instead of deriving it from the page', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Что за товар на фото' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const searchBody = streamMock.mock.calls[0][0] as { purpose: string; attachments: unknown[] }
    expect(searchBody.purpose).toBe('search')
    expect(searchBody.attachments).toEqual([])
  })

  it('never treats a recognition phrase as publication intent', () => {
    expect(resolveAttachmentPurpose('Find the product by this photo', 1)).toBe('search')
    expect(resolveAttachmentPurpose('Что за товар на фотографии', 1)).toBe('search')
    expect(resolveAttachmentPurpose('Add this photo to the product', 1)).toBe('publish')
    expect(resolveAttachmentPurpose('Добавь это фото к товару', 1)).toBe('publish')
    expect(resolveAttachmentPurpose('Загрузи фотографию в галерею товара', 1)).toBe('publish')
    expect(resolveAttachmentPurpose('Фото', 0)).toBe('search')
  })

  it('releases the transient File and requires reattachment on image retry', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
    const { items } = selectAttachmentFiles(
      [new File([bytes], 'retry.png', { type: 'image/png' })],
      0,
    )
    const attachment = items[0].attachment
    expect(getAttachmentFile(attachment.id)).not.toBeNull()
    streamMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useAdminChatStore.getState().send({
      text: 'Find the product by this photo',
      attachments: [attachment],
    })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    expect(getAttachmentFile(attachment.id)).toBeNull()
    const assistantId = useAdminChatStore.getState().messages[1].id
    useAdminChatStore.getState().retry(assistantId)
    const assistant = useAdminChatStore.getState().messages[1]
    expect(assistant.errorKey).toBe('ai_chat.errors.imageReattachRequired')
    expect(assistant.retryable).toBe(false)
    expect(streamMock).toHaveBeenCalledTimes(1)
  })

  it('reports an unavailable attachment instead of silently sending text only', async () => {
    useAdminChatStore.getState().send({
      text: 'Add this photo to the product',
      attachments: [
        { id: 'attachment-missing', kind: 'image', name: 'missing.png', size: 10, mimeType: 'image/png' },
      ],
    })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    const assistant = useAdminChatStore.getState().messages[1]
    expect(assistant.errorKey).toBe('admin.ai.errorAttachment')
    expect(streamMock).not.toHaveBeenCalled()
  })

  it('keeps its conversation, thread and proposals separate from the UXO store', async () => {
    useAdminChatStore.getState().open()
    expect(useAdminChatStore.getState().mode).toBe('compact')
    const threadBefore = useAdminChatStore.getState().threadId
    useAdminChatStore.getState().reset()
    expect(useAdminChatStore.getState().messages).toEqual([])
    expect(useAdminChatStore.getState().mode).toBe('closed')
    expect(useAdminChatStore.getState().threadId).not.toBe(threadBefore)
  })

  it('reconciles visible proposals after returning to the chat', async () => {
    streamMock.mockImplementation(async (_body, _signal, onEvent) => {
      onEvent({ type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'delegate_to_editor' })
      onEvent({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'c1',
        content: JSON.stringify({ status: 'ok', data: { summary: 'Prepared', proposal } }),
      })
      onEvent({ type: 'RUN_FINISHED' })
    })
    useAdminChatStore.getState().send({ text: 'Снизь цену' })
    await vi.waitFor(() => expect(useAdminChatStore.getState().pendingRunId).toBeNull())
    stateMock.mockResolvedValue([{ ...proposal, state: 'applied', revision: 3, allowed_actions: ['undo'] }])
    await useAdminChatStore.getState().refreshProposals()
    const updated = useAdminChatStore.getState().messages[1].blocks[0]
    expect(updated.kind === 'proposal' && updated.state).toBe('applied')
  })
})
