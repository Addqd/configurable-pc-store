/**
 * BAO chat state. Fully separate from the storefront UXO store: its own
 * messages, proposals, attachments, run id and reset lifecycle, so an
 * administrator conversation can never mix with a customer one.
 */

import { create } from 'zustand'
import {
  AdminChatError,
  applyProposal,
  discardProposal,
  fetchProposalState,
  newTransitionId,
  streamAdminChat,
  undoProposal,
  type BaoProposalView,
} from './adminApi'
import type { AdminNavigationBlock } from './adminNavigation'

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

export interface BaoMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  blocks: BaoBlock[]
  activities: BaoActivity[]
  status: 'pending' | 'complete' | 'failed' | 'cancelled'
  errorKey?: string
}

export type BaoChatMode = 'closed' | 'compact' | 'expanded'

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
  send: (input: { text: string; page?: string }) => void
  cancel: () => void
  clear: () => void
  reset: () => void
  applyBlock: (proposalId: string) => Promise<void>
  undoBlock: (proposalId: string) => Promise<void>
  discardBlock: (proposalId: string) => Promise<void>
  refreshProposals: () => Promise<void>
}

const TOOL_AGENT: Record<string, BaoAgentId> = {
  delegate_to_search: 'search',
  delegate_to_analysis: 'analysis',
  delegate_to_editor: 'editor',
}

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

function blocksFromToolResult(toolName: string, rawContent: unknown): BaoBlock[] {
  const text = Array.isArray(rawContent)
    ? rawContent.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : '')).join('')
    : typeof rawContent === 'string'
      ? rawContent
      : ''
  if (!text) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const result = parsed as { data?: unknown }
  const data = result.data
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
  if (next.kind === 'navigation' || next.kind === 'products') {
    const key = JSON.stringify(next)
    if (blocks.some((block) => JSON.stringify(block) === key)) return blocks
  }
  return [...blocks, next]
}

const abortControllers = new Map<string, AbortController>()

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

  clear: () => {
    for (const controller of abortControllers.values()) controller.abort()
    abortControllers.clear()
    set({ messages: [], threadId: newId('admin-thread'), pendingRunId: null, pendingProposalId: null })
  },

  reset: () => {
    for (const controller of abortControllers.values()) controller.abort()
    abortControllers.clear()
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

  send: ({ text, page }) => {
    const trimmed = text.trim()
    if (!trimmed || get().pendingRunId) return
    const runId = newId('run')
    const assistantId = newId('assistant')
    const controller = new AbortController()
    abortControllers.set(runId, controller)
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
          text: trimmed,
          blocks: [],
          activities: [],
          status: 'complete',
        },
        {
          id: assistantId,
          role: 'assistant',
          text: '',
          blocks: [],
          activities: [],
          status: 'pending',
        },
      ],
    }))

    const activeCalls = new Map<string, { toolName: string; activityId: string }>()
    const locale = (typeof document !== 'undefined' ? document.documentElement.lang || 'ru' : 'ru') === 'en' ? 'en' : 'ru'
    void streamAdminChat(
      {
        text: trimmed,
        runId,
        threadId: get().threadId,
        history,
        context: { page: page ?? (typeof window !== 'undefined' ? window.location.pathname : '/admin') },
        locale,
        purpose: 'search',
        attachments: [],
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
          if (!agent) return
          const activityId = newId('activity')
          activeCalls.set(String(event.toolCallId ?? ''), { toolName, activityId })
          set((state) => ({
            messages: updateAssistant(state.messages, assistantId, (message) => ({
              ...message,
              activities: [...message.activities, { id: activityId, agent, state: 'running' }],
            })),
          }))
          return
        }
        if (type === 'TOOL_CALL_RESULT') {
          const call = activeCalls.get(String(event.toolCallId ?? ''))
          if (!call) return
          activeCalls.delete(String(event.toolCallId ?? ''))
          const blocks = blocksFromToolResult(call.toolName, event.content)
          set((state) => ({
            messages: updateAssistant(state.messages, assistantId, (message) => ({
              ...message,
              activities: message.activities.map((activity) =>
                activity.id === call.activityId ? { ...activity, state: 'completed' } : activity,
              ),
              blocks: blocks.reduce(mergeBlock, message.blocks),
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
          set((state) => ({
            pendingRunId: null,
            messages: updateAssistant(state.messages, assistantId, (message) => ({
              ...message,
              status: 'complete',
            })),
          }))
          return
        }
        if (type === 'RUN_ERROR') {
          set((state) => ({
            pendingRunId: null,
            messages: updateAssistant(state.messages, assistantId, (message) => ({
              ...message,
              status: 'failed',
              errorKey: 'admin.ai.error',
            })),
          }))
        }
      },
    )
      .catch((error: unknown) => {
        const cancelled = error instanceof DOMException && error.name === 'AbortError'
        const errorKey =
          cancelled
            ? undefined
            : error instanceof AdminChatError && error.code === 'unauthorized'
              ? 'admin.ai.errorUnauthorized'
              : error instanceof AdminChatError && error.code === 'busy'
                ? 'admin.ai.errorBusy'
                : 'admin.ai.error'
        set((state) => ({
          pendingRunId: null,
          messages: updateAssistant(state.messages, assistantId, (message) => ({
            ...message,
            status: cancelled ? 'cancelled' : 'failed',
            errorKey,
          })),
        }))
      })
      .finally(() => {
        abortControllers.delete(runId)
      })
  },

  applyBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await applyProposal(proposalId, newTransitionId(), proposal.revision)
      set((state) => ({ messages: replaceProposal(state.messages, response.proposal), pendingProposalId: null }))
    } catch {
      set((state) => ({
        pendingProposalId: null,
        messages: replaceProposal(state.messages, { ...proposal, state: 'conflict' }),
      }))
    }
  },

  undoBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await undoProposal(proposalId, newTransitionId(), proposal.revision)
      set((state) => ({ messages: replaceProposal(state.messages, response.proposal), pendingProposalId: null }))
    } catch {
      set({ pendingProposalId: null })
    }
  },

  discardBlock: async (proposalId) => {
    const proposal = findProposal(get().messages, proposalId)
    if (!proposal || get().pendingProposalId) return
    set({ pendingProposalId: proposalId })
    try {
      const response = await discardProposal(proposalId, proposal.revision)
      set((state) => ({ messages: replaceProposal(state.messages, response.proposal), pendingProposalId: null }))
    } catch {
      set({ pendingProposalId: null })
    }
  },

  refreshProposals: async () => {
    const ids = get()
      .messages.flatMap((message) => message.blocks.filter((block): block is BaoProposalView => block.kind === 'proposal'))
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

export function findProposal(messages: BaoMessage[], proposalId: string): BaoProposalView | null {
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.kind === 'proposal' && block.proposal_id === proposalId) return block
    }
  }
  return null
}
