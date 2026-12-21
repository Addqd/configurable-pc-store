import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAttachmentFile,
  resetAttachmentRegistry,
  selectAttachmentFiles,
} from './attachments'
import { resetAIChatStore, setAgentAdapter, useAIChatStore } from './aiChatStore'
import { clearUndoSnapshots } from './undoProposal'
import { useAccountStore } from '../../stores/accountStore'
import { useBuilderStore } from '../../stores/builderStore'
import type { AgentAdapter, AgentRunRequest, ChatAttachment } from './types'

/**
 * Failed-run retry for a visual request: the transient File of the photograph
 * is released after processing, so retrying must never silently turn the image
 * search into a text-only request. Ordinary text-only retries stay available.
 */

function imageFile(name = 'gpu.png'): File {
  const file = new File(['x'], name, { type: 'image/png' })
  Object.defineProperty(file, 'size', { value: 1024 })
  return file
}

function withAttachment(): ChatAttachment {
  const selection = selectAttachmentFiles([imageFile()], 0)
  const item = selection.items[0]
  if (!item) throw new Error('attachment was not selected')
  return item.attachment
}

function seedConversation(attachments: ChatAttachment[]) {
  useAIChatStore.setState({
    ready: true,
    sessionVerified: true,
    ownerAccountId: null,
    mode: 'compact',
    threadId: 'thread-1',
    draft: '',
    pendingRunId: null,
    messages: [
      {
        id: 'user-1',
        role: 'user',
        createdAt: 1,
        text: 'Найди похожую видеокарту',
        attachments,
        activities: [],
        results: [],
        status: 'complete',
        activitiesOpen: false,
        durationMs: null,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        createdAt: 2,
        text: '',
        attachments: [],
        activities: [],
        results: [],
        status: 'failed',
        errorKey: 'ai_chat.errors.capacity',
        retryable: true,
        retryPrompt: 'Найди похожую видеокарту',
        activitiesOpen: true,
        durationMs: 10,
      },
    ],
  })
}

let runCalls: AgentRunRequest[] = []

const adapter: AgentAdapter = {
  id: 'test-adapter',
  async run(request) {
    runCalls.push(request)
  },
}

beforeEach(() => {
  sessionStorage.clear()
  resetAIChatStore()
  resetAttachmentRegistry()
  clearUndoSnapshots()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  useBuilderStore.getState().clearAll()
  runCalls = []
  setAgentAdapter(adapter)
  URL.createObjectURL = vi.fn(() => 'blob:test/1')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  resetAIChatStore()
  resetAttachmentRegistry()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('failed image request retry', () => {
  it('requires reattaching the photograph when the original File is gone', () => {
    const attachment = withAttachment()
    seedConversation([attachment])
    // The adapter releases the transient binary after processing the image.
    resetAttachmentRegistry()
    expect(getAttachmentFile(attachment.id)).toBeNull()

    const runId = useAIChatStore.getState().retryFailedRun('assistant-1')
    expect(runId).toBeNull()
    expect(runCalls).toHaveLength(0)
    const failed = useAIChatStore.getState().messages[1]
    expect(failed.errorKey).toBe('ai_chat.errors.imageReattachRequired')
    expect(failed.retryable).toBe(false)
  })

  it('resends the photograph while the transient File is still available', () => {
    const attachment = withAttachment()
    seedConversation([attachment])
    expect(getAttachmentFile(attachment.id)).not.toBeNull()

    const runId = useAIChatStore.getState().retryFailedRun('assistant-1')
    expect(runId).not.toBeNull()
    expect(runCalls).toHaveLength(1)
    expect(runCalls[0].attachments.map((item) => item.id)).toEqual([attachment.id])
  })

  it('keeps ordinary text-only retry functionality', () => {
    seedConversation([])
    const runId = useAIChatStore.getState().retryFailedRun('assistant-1')
    expect(runId).not.toBeNull()
    expect(runCalls).toHaveLength(1)
    expect(runCalls[0].attachments).toEqual([])
    expect(runCalls[0].prompt).toBe('Найди похожую видеокарту')
  })
})
