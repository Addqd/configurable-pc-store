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

import { useAdminChatStore } from './adminChatStore'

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

  it('marks the card as a conflict when the server refuses the transition', async () => {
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
    applyMock.mockRejectedValue(new Error('conflict'))
    await useAdminChatStore.getState().applyBlock('bao_1')
    const updated = useAdminChatStore.getState().messages[1].blocks[0]
    expect(updated.kind === 'proposal' && updated.state).toBe('conflict')
    expect(useAdminChatStore.getState().pendingProposalId).toBeNull()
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
