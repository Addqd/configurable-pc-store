/**
 * BAO chat state. Fully separate from the storefront UXO store: its own
 * messages, proposals, attachments, run id and reset lifecycle, so an
 * administrator conversation can never mix with a customer one.
 */

import { create } from 'zustand'
import type { QueryClient } from '@tanstack/react-query'
import {
  AdminChatError,
  applyProposal,
  discardProposal,
  fetchProposalState,
  newTransitionId,
  streamAdminChat,
  undoProposal,
  type BaoProposalView,
  type ChatAttachmentPayload,
} from './adminApi'
import type { AdminNavigationBlock } from './adminNavigation'
import { invalidateAfterBaoTransition } from './adminCacheInvalidation'
import {
  adminErrorKey,
  adminHttpFailureKey,
  adminRunFailureKey,
  specialistFailureKey,
} from './adminFailureMessages'
import { getAttachmentFile, releaseAttachmentFiles } from '../attachments'
import type { ChatAttachment } from '../types'

export interface BaoProductCard {
  product_id: number
  slug: string
  name: string
  sku: string | null
  category_slug: string
  category_name: string
  price_rub: string
  stock_quantity: number
  is_active: boolean
  availability: 'in_stock' | 'out_of_stock' | 'unknown'
  image_url: string
  short_specs: string[]
}

export type BaoBlock =
  | { kind: 'products'; products: BaoProductCard[] }
  | AdminNavigationBlock
  | BaoProposalView

export type BaoAgentId = 'search' | 'analysis' | 'editor'

export interface BaoActivity {
  id: string
  agent: BaoAgentId
  state: 'running' | 'completed' | 'failed'
}

export type BaoChatMode = 'closed' | 'compact' | 'expanded'

export type AttachmentPurpose = 'search' | 'publish'

export interface BaoMessage {
  id: string
  role: 'user' | 'assistant'
  createdAt: number
  text: string
  attachments: ChatAttachment[]
  blocks: BaoBlock[]
  activities: BaoActivity[]
  activitiesOpen: boolean
  status: 'pending' | 'complete' | 'failed' | 'cancelled'
  errorKey?: string
  retryable?: boolean
  durationMs?: number | null
}

interface BaoState {
  mode: BaoChatMode
  threadId: string
  draft: string
  messages: BaoMessage[]
  pendingRunId: string | null
  pendingProposalId: string | null
  open: () => void
  close: () => void
  expand: () => void
  collapse: () => void
  setDraft: (draft: string) => void
  send: (input: {
    text: string
    page?: string
    attachments?: readonly ChatAttachment[]
  }) => string | null
  retry: (messageId: string) => void
  cancel: () => void
  clear: () => void
  reset: () => void
  toggleActivities: (messageId: string) => void
  applyBlock: (proposalId: string) => Promise<void>
  undoBlock: (proposalId: string) => Promise<void>
  discardBlock: (proposalId: string) => Promise<void>
  refreshProposals: () => Promise<void>
  setQueryClient: (client: QueryClient | null) => void
}

const TOOL_AGENT: Record<string, BaoAgentId> = {
  delegate_to_search: 'search',
  delegate_to_analysis: 'analysis',
  delegate_to_editor: 'editor',
}

/** Specialist tools whose verified payload becomes a chat block. */
const BLOCK_TOOLS = new Set([
  'delegate_to_search',
  'delegate_to_editor',
  'prepare_admin_navigation',
])

const PUBLISH_INTENT =
  /(добав\w*|загруз\w*|публик\w*|прикреп\w*|add|upload|publish|attach)/i

/**
 * Attachment purpose is stated by the administrator's own intent, never derived
 * from the page the chat is opened on: a question about a photograph is a search,
 * an explicit request to attach photographs to a product is a publication.
 */
export function resolveAttachmentPurpose(
  text: string,
  attachmentCount: number,
): AttachmentPurpose {
  if (attachmentCount === 0) return 'search'
  if (
    PUBLISH_INTENT.test(text) &&
    /(товар|карточк|галере|фото|сним|изображен|product|gallery|photo|image)/i.test(text)
  ) {
    return 'publish'
  }
  return 'search'
}

function transitionFor(proposalId: string, action: 'apply' | 'undo'): string {
  const existing = unresolvedTransitions.get(proposalId)
  if (existing && existing.action === action) return existing.transitionId
  const transitionId = newTransitionId()
  unresolvedTransitions.set(proposalId, { action, transitionId })
  return transitionId
}
function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

function parseToolPayload(rawContent: unknown): { status: string; data: unknown } | null {
  const text = Array.isArray(rawContent)
    ? rawContent
        .map((part) =>
          part && typeof part === 'object' && 'text' in part
            ? String((part as { text: unknown }).text)
            : '',
        )
        .join('')
    : typeof rawContent === 'string'
      ? rawContent
      : ''
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const result = parsed as { status?: unknown; data?: unknown }
  return {
    status: typeof result.status === 'string' ? result.status : 'ok',
    data: result.data,
  }
}

function blocksFromToolResult(toolName: string, data: unknown): BaoBlock[] {
  if (!data || typeof data !== 'object') return []
  const payload = data as Record<string, unknown>
  if (toolName === 'delegate_to_search') {
    const products = payload.products as { items?: BaoProductCard[] } | undefined
    if (products?.items?.length) return [{ kind: 'products', products: products.items }]
    const image = payload.image as { candidates?: BaoProductCard[] } | undefined
    if (image?.candidates?.length) return [{ kind: 'products', products: image.candidates }]
    const product = payload.product as { product?: BaoProductCard } | undefined
    if (product?.product) return [{ kind: 'products', products: [product.product] }]
    return []
  }
  if (toolName === 'delegate_to_editor') {
    const proposal = payload.proposal as BaoProposalView | undefined
    return proposal && proposal.kind === 'proposal' ? [proposal] : []
  }
  if (toolName === 'prepare_admin_navigation') {
    if (typeof payload.destination === 'string' && typeof payload.label_key === 'string') {
      return [
        {
          kind: 'navigation',
          destination: payload.destination,
          label_key: payload.label_key,
          params: (payload.params as Record<string, unknown>) ?? {},
          state: payload.state === 'ready' ? 'ready' : 'unavailable',
        } as AdminNavigationBlock,
      ]
    }
  }
  return []
}

function blocksFromCustomEvent(value: unknown): BaoBlock[] {
  if (!value || typeof value !== 'object') return []
  const blocks = (value as { blocks?: unknown }).blocks
  if (!Array.isArray(blocks)) return []
  const result: BaoBlock[] = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const typed = block as Record<string, unknown>
    if (typed.kind === 'products' && Array.isArray(typed.products)) {
      result.push({ kind: 'products', products: typed.products as BaoProductCard[] })
    } else if (typed.kind === 'navigation' && typeof typed.destination === 'string') {
      result.push({
        kind: 'navigation',
        destination: typed.destination,
        label_key: String(typed.label_key ?? ''),
        params: (typed.params as Record<string, unknown>) ?? {},
        state: typed.state === 'ready' ? 'ready' : 'unavailable',
      } as AdminNavigationBlock)
    } else if (typed.kind === 'proposal' && typeof typed.proposal_id === 'string') {
      result.push(typed as unknown as BaoProposalView)
    }
  }
  return result
}

function mergeBlock(blocks: BaoBlock[], next: BaoBlock): BaoBlock[] {
  if (next.kind === 'proposal') {
    const rest = blocks.filter(
      (block) => !(block.kind === 'proposal' && block.proposal_id === next.proposal_id),
    )
    return [...rest, next]
  }
  const key = JSON.stringify(next)
  if (blocks.some((block) => JSON.stringify(block) === key)) return blocks
  return [...blocks, next]
}

const abortControllers = new Map<string, AbortController>()
let queryClientRef: QueryClient | null = null

/**
 * Transition ids of unresolved network operations.
 *
 * A lost response is not proof that the write did not happen, so retrying the
 * same operation reuses its original key: the server then answers with the
 * recorded result instead of creating a second entity.
 */
const unresolvedTransitions = new Map<string, { action: string; transitionId: string }>()

function updateAssistant(
  messages: BaoMessage[],
  messageId: string,
  update: (message: BaoMessage) => BaoMessage,
): BaoMessage[] {
  return messages.map((message) => (message.id === messageId ? update(message) : message))
}

function replaceProposal(messages: BaoMessage[], proposal: BaoProposalView): BaoMessage[] {
  return messages.map((message) => ({
    ...message,
    blocks: message.blocks.map((block) =>
      block.kind === 'proposal' && block.proposal_id === proposal.proposal_id ? proposal : block,
    ),
  }))
}

export const useAdminChatStore = create<BaoState>()((set, get) => ({
  mode: 'closed',
  threadId: newId('admin-thread'),
  draft: '',
  messages: [],
  pendingRunId: null,
  pendingProposalId: null,

  open: () => set({ mode: 'compact' }),
  close: () => set({ mode: 'closed' }),
  expand: () => set({ mode: 'expanded' }),
  collapse: () => set({ mode: 'compact' }),
  setDraft: (draft) => set({ draft }),
  setQueryClient: (client) => {
    queryClientRef = client
  },

  toggleActivities: (messageId) =>
    set((state) => ({
      messages: updateAssistant(state.messages, messageId, (message) => ({
        ...message,
        activitiesOpen: !message.activitiesOpen,
      })),
    })),

  clear: () => {
    for (const controller of abortControllers.values()) controller.abort()
    abortControllers.clear()
    unresolvedTransitions.clear()
    set({ messages: [], threadId: newId('admin-thread'), pendingRunId: null, pendingProposalId: null })
  },

  reset: () => {
    for (const controller of abortControllers.values()) controller.abort()
    abortControllers.clear()
    unresolvedTransitions.clear()
    set({
      mode: 'closed',
      messages: [],
      draft: '',
      threadId: newId('admin-thread'),
      pendingRunId: null,
      pendingProposalId: null,
    })
  },

  cancel: () => {
    const runId = get().pendingRunId
    if (!runId) return
    abortControllers.get(runId)?.abort()
  },

  retry: (messageId) => {
    const messages = get().messages
    const index = messages.findIndex((message) => message.id === messageId)
    if (index < 1) return
    const user = messages[index - 1]
    if (user.role !== 'user') return
    // The transient File of a photograph is released after processing. Retrying
    // an image request must never silently become a text-only request.
    if (user.attachments.some((item) => !getAttachmentFile(item.id))) {
      set({
        messages: updateAssistant(messages, messageId, (message) => ({
          ...message,
          status: 'failed',
          errorKey: 'ai_chat.errors.imageReattachRequired',
          retryable: false,
        })),
      })
      return
    }
    set({ messages: messages.slice(0, index - 1) })
    get().send({ text: user.text, attachments: user.attachments })
  },

  send: ({ text, page, attachments = [] }) => {
    const trimmed = text.trim()
    if ((!trimmed && attachments.length === 0) || get().pendingRunId) return null
    const runId = newId('run')
    const assistantId = newId('assistant')
    const controller = new AbortController()
    abortControllers.set(runId, controller)
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()

    const purpose = resolveAttachmentPurpose(trimmed, attachments.length)

    const history = get()
      .messages.filter((message) => message.text.trim())
      .slice(-12)
      .map((message) => ({ role: message.role, content: message.text }))

    set((state) => ({
      draft: '',
      pendingRunId: runId,
      messages: [
        ...state.messages,
        {
          id: newId('user'),
          role: 'user',
          createdAt: Date.now(),
          text: trimmed,
          attachments: [...attachments],
          blocks: [],
          activities: [],
          activitiesOpen: true,
          status: 'complete',
        },
        {
          id: assistantId,
          role: 'assistant',
          createdAt: Date.now(),
          text: '',
          attachments: [],
          blocks: [],
          activities: [],
          activitiesOpen: true,
          status: 'pending',
        },
      ],
    }))

    const activeCalls = new Map<string, { toolName: string; activityId: string | null }>()
    const locale =
      (typeof document !== 'undefined' ? document.documentElement.lang || 'ru' : 'ru') === 'en'
        ? 'en'
        : 'ru'
    let terminal = false

    const finish = (status: BaoMessage['status'], errorKey?: string) => {
      terminal = true
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      set((state) => ({
        pendingRunId: null,
        messages: updateAssistant(state.messages, assistantId, (message) => ({
          ...message,
          status,
          // A finished run keeps a specialist failure that really happened.
          errorKey: status === 'complete' ? (message.errorKey ?? errorKey) : errorKey,
          retryable: status === 'failed',
          durationMs: Math.max(0, Math.round(elapsed)),
        })),
      }))
    }

    void (async () => {
      try {
        const payloads = await readAttachmentPayloads(attachments)
        // The binary belongs to this request only: the sent message keeps its
        // metadata and preview, never a live File reference.
        releaseAttachmentFiles(attachments.map((item) => item.id))
        if (payloads.length !== attachments.length) {
          finish('failed', adminErrorKey('attachment'))
          return
        }
        await streamAdminChat(
          {
            text: trimmed,
            runId,
            threadId: get().threadId,
            history,
            context: {
              page: page ?? (typeof window !== 'undefined' ? window.location.pathname : '/admin'),
            },
            locale,
            purpose,
            attachments: payloads,
          },
          controller.signal,
          (event) => {
            const type = event.type
            if (type === 'TEXT_MESSAGE_CONTENT' && typeof event.delta === 'string') {
              const delta = event.delta
              set((state) => ({
                messages: updateAssistant(state.messages, assistantId, (message) => ({
                  ...message,
                  text: message.text + delta,
                })),
              }))
              return
            }
            if (type === 'TOOL_CALL_START') {
              const toolName = typeof event.toolCallName === 'string' ? event.toolCallName : ''
              const agent = TOOL_AGENT[toolName]
              const callId = String(event.toolCallId ?? '')
              if (!agent) {
                // Navigation and other orchestrator tools produce no activity row,
                // but their verified result is still read from this call.
                activeCalls.set(callId, { toolName, activityId: null })
                return
              }
              const activityId = newId('activity')
              activeCalls.set(callId, { toolName, activityId })
              set((state) => ({
                messages: updateAssistant(state.messages, assistantId, (message) => ({
                  ...message,
                  activities: [
                    ...message.activities,
                    { id: activityId, agent, state: 'running' },
                  ],
                })),
              }))
              return
            }
            if (type === 'TOOL_CALL_RESULT') {
              const call = activeCalls.get(String(event.toolCallId ?? ''))
              if (!call) return
              activeCalls.delete(String(event.toolCallId ?? ''))
              const parsed = parseToolPayload(event.content)
              const blocks =
                parsed && BLOCK_TOOLS.has(call.toolName)
                  ? blocksFromToolResult(call.toolName, parsed.data)
                  : []
              const failedKey = parsed ? specialistFailureKey(parsed.status) : null
              set((state) => ({
                messages: updateAssistant(state.messages, assistantId, (message) => ({
                  ...message,
                  activities: call.activityId
                    ? message.activities.map((activity) =>
                        activity.id === call.activityId
                          ? {
                              ...activity,
                              state: failedKey ? 'failed' : 'completed',
                            }
                          : activity,
                      )
                    : message.activities,
                  blocks: blocks.reduce(mergeBlock, message.blocks),
                  errorKey: failedKey ?? message.errorKey,
                })),
              }))
              return
            }
            if (type === 'CUSTOM' && event.name === 'bao_result') {
              const blocks = blocksFromCustomEvent(event.value)
              if (blocks.length === 0) return
              set((state) => ({
                messages: updateAssistant(state.messages, assistantId, (message) => ({
                  ...message,
                  blocks: blocks.reduce(mergeBlock, message.blocks),
                })),
              }))
              return
            }
            if (type === 'RUN_FINISHED') {
              finish('complete')
              return
            }
            if (type === 'RUN_ERROR') {
              finish(
                'failed',
                adminRunFailureKey(
                  typeof event.message === 'string' ? event.message : undefined,
                ),
              )
            }
          },
        )
        if (!terminal) {
          // A stream that closes without a terminal event is an interruption, not
          // a successful answer: pending state is cleared and the user is told.
          finish('failed', adminErrorKey('stream'))
        }
      } catch (error) {
        const cancelled = error instanceof DOMException && error.name === 'AbortError'
        if (cancelled) {
          finish('cancelled')
        } else if (error instanceof AdminChatError) {
          finish('failed', adminHttpFailureKey(error.status, error.code))
        } else if (error instanceof TypeError) {
          finish('failed', adminErrorKey('network'))
        } else {
          finish('failed', adminErrorKey('unexpected'))
        }
      }
    })().finally(() => {
      abortControllers.delete(runId)
    })
    return runId
  },

  applyBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await applyProposal(proposalId, transitionFor(proposalId, 'apply'), proposal.revision)
      unresolvedTransitions.delete(proposalId)
      set((state) => ({
        messages: replaceProposal(state.messages, response.proposal),
        pendingProposalId: null,
      }))
      if (queryClientRef) {
        await invalidateAfterBaoTransition(queryClientRef, response.invalidated)
      }
    } catch (error) {
      if (!(error instanceof TypeError)) unresolvedTransitions.delete(proposalId)
      set((state) => ({ pendingProposalId: null, ...proposalFailure(state, proposal, error) }))
    }
  },

  undoBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await undoProposal(proposalId, transitionFor(proposalId, 'undo'), proposal.revision)
      unresolvedTransitions.delete(proposalId)
      set((state) => ({
        messages: replaceProposal(state.messages, response.proposal),
        pendingProposalId: null,
      }))
      if (queryClientRef) {
        await invalidateAfterBaoTransition(queryClientRef, response.invalidated)
      }
    } catch (error) {
      if (!(error instanceof TypeError)) unresolvedTransitions.delete(proposalId)
      set((state) => ({ pendingProposalId: null, ...proposalFailure(state, proposal, error) }))
    }
  },

  discardBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await discardProposal(proposalId, proposal.revision)
      set((state) => ({
        messages: replaceProposal(state.messages, response.proposal),
        pendingProposalId: null,
      }))
    } catch (error) {
      set((state) => ({ pendingProposalId: null, ...proposalFailure(state, proposal, error) }))
    }
  },

  refreshProposals: async () => {
    const ids = get()
      .messages.flatMap((message) =>
        message.blocks.filter((block): block is BaoProposalView => block.kind === 'proposal'),
      )
      .map((proposal) => proposal.proposal_id)
    if (ids.length === 0) return
    try {
      const proposals = await fetchProposalState(ids)
      set((state) => ({ messages: proposals.reduce(replaceProposal, state.messages) }))
    } catch {
      // A failed reconciliation keeps the visible state; the next action re-checks.
    }
  },
}))

/**
 * One failed transition is classified by the server answer, never by the mere
 * fact that it failed: only a real revision/data conflict marks the card as a
 * conflict, and an unavailable proposal shows the expired state.
 */
function proposalFailure(
  state: BaoState,
  proposal: BaoProposalView,
  error: unknown,
): Partial<BaoState> {
  if (error instanceof AdminChatError) {
    if (error.status === 409) {
      return { messages: replaceProposal(state.messages, { ...proposal, state: 'conflict' }) }
    }
    if (error.status === 404) {
      return { messages: replaceProposal(state.messages, { ...proposal, state: 'expired' }) }
    }
    return {
      messages: markProposalError(state.messages, proposal.proposal_id, adminHttpFailureKey(error.status, error.code)),
    }
  }
  if (error instanceof TypeError) {
    return {
      messages: markProposalError(state.messages, proposal.proposal_id, adminErrorKey('network')),
    }
  }
  return {
    messages: markProposalError(state.messages, proposal.proposal_id, adminErrorKey('unexpected')),
  }
}

function markProposalError(
  messages: BaoMessage[],
  proposalId: string,
  errorKey: string,
): BaoMessage[] {
  return messages.map((message) =>
    message.blocks.some((block) => block.kind === 'proposal' && block.proposal_id === proposalId)
      ? { ...message, errorKey }
      : message,
  )
}

async function readAttachmentPayloads(
  attachments: readonly ChatAttachment[],
): Promise<ChatAttachmentPayload[]> {
  const payloads: ChatAttachmentPayload[] = []
  for (const attachment of attachments) {
    const file = getAttachmentFile(attachment.id)
    if (!file) continue
    const buffer = await file.arrayBuffer()
    payloads.push({
      filename: attachment.name,
      mimeType: file.type,
      bytes: new Uint8Array(buffer),
    })
  }
  return payloads
}

export function findProposal(messages: BaoMessage[], proposalId: string): BaoProposalView | null {
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.kind === 'proposal' && block.proposal_id === proposalId) return block
    }
  }
  return null
}
