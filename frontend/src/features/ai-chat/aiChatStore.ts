import { create } from 'zustand'
import { z } from 'zod'
import type { SessionPhase } from '../../stores/accountStore'
import { getLanguage } from '../../i18n'
import { releaseAllAttachmentPreviews } from './attachments'
import { AgentRunAbortedError, mockAgentAdapter } from './mockAdapter'
import type {
  AgentAdapter,
  AgentActivity,
  AgentRunRequest,
  AgentUiEvent,
  ChatAttachment,
  ChatMessage,
  ChatMode,
  ChatResult,
} from './types'

/**
 * The one store of the AI chat.
 *
 * It is deliberately separate from `uiStore` (global chrome), `builderStore`
 * (configurator selections) and the TanStack Query cache: a conversation is the
 * chat's own state, and nothing in Phase 1 writes to any of the others.
 *
 * Persistence is `sessionStorage`-only and owner-scoped: every snapshot records the
 * account it belongs to, and a snapshot is only ever adopted by the same owner.
 * Attachments are stored as metadata only — never a file, an object URL or a data
 * URL — so no binary content can survive in storage.
 */

export const AI_CHAT_STORAGE_KEY = 'pc-builder-ai-chat'
const STORAGE_VERSION = 1

/* -------------------------------------------------------------------------- */
/* Snapshot schema — `sessionStorage` is untrusted input and is validated.     */
/* -------------------------------------------------------------------------- */

const activitySchema = z.object({
  id: z.string().min(1),
  agent: z.enum(['catalog', 'builder', 'value']),
  state: z.enum(['pending', 'running', 'completed', 'failed']),
})

const attachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['image', 'document']),
  name: z.string(),
  size: z.number().nonnegative(),
  mimeType: z.string(),
})

const demoProductSchema = z.object({
  id: z.string(),
  name: z.string(),
  categoryKey: z.string(),
  specs: z.array(z.string()),
  priceRub: z.number(),
})

const demoBuildSchema = z.object({
  id: z.string(),
  titleKey: z.string(),
  slots: z.array(
    z.object({
      id: z.string(),
      labelKey: z.string(),
      valueKey: z.string(),
      tone: z.enum(['default', 'success']),
    }),
  ),
  items: z.array(
    z.object({ id: z.string(), roleKey: z.string(), name: z.string(), priceRub: z.number() }),
  ),
  totalRub: z.number(),
})

const resultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('build'), id: z.string(), build: demoBuildSchema }),
  z.object({ kind: z.literal('products'), id: z.string(), products: z.array(demoProductSchema) }),
])

const messageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  createdAt: z.number(),
  text: z.string().max(20000),
  attachments: z.array(attachmentSchema).max(8),
  activities: z.array(activitySchema).max(16),
  results: z.array(resultSchema).max(8),
  status: z.enum(['pending', 'complete', 'failed', 'cancelled']),
  errorKey: z.string().max(120).optional(),
  activitiesOpen: z.boolean(),
})

const snapshotSchema = z.object({
  version: z.literal(STORAGE_VERSION),
  ownerAccountId: z.string().nullable(),
  threadId: z.string().min(1),
  draft: z.string().max(4000),
  messages: z.array(messageSchema).max(100),
})

type Snapshot = z.infer<typeof snapshotSchema>

function readSnapshot(): Snapshot | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(AI_CHAT_STORAGE_KEY)
    if (!raw) return null
    const parsed = snapshotSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      sessionStorage.removeItem(AI_CHAT_STORAGE_KEY)
      return null
    }
    return parsed.data
  } catch {
    // Blocked, corrupt or unreadable storage: start from an empty conversation.
    return null
  }
}

function writeSnapshot(snapshot: Snapshot): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // A full or blocked storage must not break the conversation in memory.
  }
}

function clearSnapshot(): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(AI_CHAT_STORAGE_KEY)
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
}

/* -------------------------------------------------------------------------- */
/* Ids                                                                        */
/* -------------------------------------------------------------------------- */

let counter = 0

function nextId(prefix: string): string {
  const globalCrypto = typeof crypto === 'undefined' ? undefined : crypto
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return `${prefix}-${globalCrypto.randomUUID()}`
  }
  counter += 1
  return `${prefix}-${Date.now().toString(36)}-${counter}`
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

export interface SendInput {
  text: string
  attachments?: ChatAttachment[]
}

export interface AIChatState {
  /** Presentation state only — not persisted, a reload starts from the launcher. */
  mode: ChatMode
  /** False until the session phase has resolved and the snapshot decision is made. */
  ready: boolean
  /** Account the current conversation belongs to (`null` = guest). */
  ownerAccountId: string | null
  threadId: string
  messages: ChatMessage[]
  draft: string
  pendingRunId: string | null

  open: () => void
  close: () => void
  expand: () => void
  collapse: () => void
  setDraft: (draft: string) => void
  toggleActivities: (messageId: string) => void
  /** Loads the snapshot of this owner, or clears everything that belongs to another one. */
  hydrateFor: (phase: SessionPhase, accountId: string | null) => void
  /** Sends a message and starts one mock run. Returns the run id, or `null`. */
  send: (input: SendInput) => string | null
  cancelRun: () => void
  clearConversation: () => void
  applyEvent: (event: AgentUiEvent) => void
  dispose: () => void
}

/** One active run at a time, so the abort handle lives outside the store state. */
let activeRun: { runId: string; controller: AbortController } | null = null
let adapter: AgentAdapter = mockAgentAdapter

/** Swaps the transport behind the adapter boundary (tests, Phase 2 runtime). */
export function setAgentAdapter(next: AgentAdapter | null): void {
  adapter = next ?? mockAgentAdapter
}

const assistantMessageId = (runId: string) => runId

function persist(): void {
  const { ready, ownerAccountId, threadId, messages, draft } = useAIChatStore.getState()
  if (!ready) return
  writeSnapshot({
    version: STORAGE_VERSION,
    ownerAccountId,
    threadId,
    draft,
    messages,
  })
}

function replaceMessage(
  messages: readonly ChatMessage[],
  messageId: string,
  patch: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  return messages.map((message) => (message.id === messageId ? patch(message) : message))
}

function patchActivities(
  message: ChatMessage,
  patch: (activities: AgentActivity[]) => AgentActivity[],
): ChatMessage {
  return { ...message, activities: patch(message.activities) }
}

function addResult(results: readonly ChatResult[], result: ChatResult): ChatResult[] {
  return results.some((item) => item.id === result.id) ? [...results] : [...results, result]
}

export const useAIChatStore = create<AIChatState>()((set, get) => ({
  mode: 'closed',
  ready: false,
  ownerAccountId: null,
  threadId: nextId('thread'),
  messages: [],
  draft: '',
  pendingRunId: null,

  open: () => set({ mode: 'compact' }),
  close: () => set({ mode: 'closed' }),
  expand: () => set({ mode: 'expanded' }),
  collapse: () => set({ mode: 'compact' }),

  setDraft: (draft) => {
    set({ draft })
    persist()
  },

  toggleActivities: (messageId) => {
    set({
      messages: replaceMessage(get().messages, messageId, (message) => ({
        ...message,
        activitiesOpen: !message.activitiesOpen,
      })),
    })
    persist()
  },

  hydrateFor: (phase, accountId) => {
    // The session is still being resolved: show nothing that could belong to
    // somebody else, and leave storage untouched.
    if (phase === 'restoring') {
      if (get().ready) set({ ready: false, messages: [], draft: '', pendingRunId: null })
      return
    }
    const owner = phase === 'authenticated' ? accountId : null
    const current = get()
    // Already resolved for this owner: a re-run of the effect must not reset a
    // live conversation or interrupt a running response.
    if (current.ready && current.ownerAccountId === owner) return

    const snapshot = readSnapshot()
    if (snapshot && snapshot.ownerAccountId === owner) {
      const messages = snapshot.messages.map((message) =>
        message.status === 'pending'
          ? {
              ...message,
              // A run cannot survive a reload: report it as interrupted.
              status: 'cancelled' as const,
              activities: message.activities.map((activity) =>
                activity.state === 'running' ? { ...activity, state: 'pending' as const } : activity,
              ),
            }
          : message,
      )
      set({
        ready: true,
        ownerAccountId: owner,
        threadId: snapshot.threadId,
        messages,
        draft: snapshot.draft,
        pendingRunId: null,
      })
      return
    }

    // Never show another owner's history. The snapshot of a signed-in visitor is
    // kept while the session could not be verified (`unavailable`), because the
    // visitor may well be its owner once the server answers.
    releaseAllAttachmentPreviews()
    set({
      ready: true,
      ownerAccountId: owner,
      threadId: nextId('thread'),
      messages: [],
      draft: '',
      pendingRunId: null,
    })
    if (snapshot && phase !== 'unavailable') clearSnapshot()
  },

  send: ({ text, attachments = [] }) => {
    const state = get()
    if (!state.ready || state.pendingRunId) return null
    const prompt = text.trim()
    if (!prompt && attachments.length === 0) return null

    const runId = nextId('run')
    const now = Date.now()
    const userMessage: ChatMessage = {
      id: nextId('msg'),
      role: 'user',
      createdAt: now,
      text: prompt,
      attachments: [...attachments],
      activities: [],
      results: [],
      status: 'complete',
      activitiesOpen: false,
    }
    const assistantMessage: ChatMessage = {
      id: assistantMessageId(runId),
      role: 'assistant',
      createdAt: now,
      text: '',
      attachments: [],
      activities: [],
      results: [],
      status: 'pending',
      activitiesOpen: true,
    }
    const history = state.messages
    set({
      messages: [...history, userMessage, assistantMessage],
      draft: '',
      pendingRunId: runId,
    })
    persist()

    const controller = new AbortController()
    activeRun = { runId, controller }
    const request: AgentRunRequest = {
      runId,
      threadId: state.threadId,
      prompt,
      attachments: [...attachments],
      language: getLanguage(),
      history,
    }

    void adapter
      .run(request, { signal: controller.signal, emit: (event) => get().applyEvent(event) })
      .catch((error: unknown) => {
        if (error instanceof AgentRunAbortedError || controller.signal.aborted) {
          get().applyEvent({ type: 'run_cancelled', runId })
          return
        }
        get().applyEvent({ type: 'run_failed', runId, errorKey: 'ai_chat.errors.failed' })
      })
      .finally(() => {
        if (activeRun?.runId === runId) activeRun = null
      })

    return runId
  },

  cancelRun: () => {
    const runId = get().pendingRunId
    if (!runId) return
    activeRun?.controller.abort()
    get().applyEvent({ type: 'run_cancelled', runId })
  },

  clearConversation: () => {
    if (activeRun) {
      activeRun.controller.abort()
      activeRun = null
    }
    releaseAllAttachmentPreviews()
    set({
      messages: [],
      draft: '',
      pendingRunId: null,
      threadId: nextId('thread'),
    })
    persist()
  },

  applyEvent: (event) => {
    const state = get()
    // Only the run that is actually pending may change the conversation, so a
    // late event of a cancelled or previous run can never be appended.
    if (!state.pendingRunId || event.runId !== state.pendingRunId) return
    const messageId = assistantMessageId(event.runId)

    switch (event.type) {
      case 'run_started': {
        const planned = event.agents ?? []
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            activitiesOpen: true,
            activities: planned.map((agent) => ({
              id: `${event.runId}-${agent}`,
              agent,
              state: 'pending' as const,
            })),
          })),
        })
        break
      }
      case 'activity_started': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) =>
            patchActivities(message, (activities) => {
              const known = activities.some((activity) => activity.id === event.activityId)
              return known
                ? activities.map((activity) =>
                    activity.id === event.activityId
                      ? { ...activity, state: 'running' as const }
                      : activity,
                  )
                : [...activities, { id: event.activityId, agent: event.agent, state: 'running' as const }]
            }),
          ),
        })
        break
      }
      case 'activity_completed':
      case 'activity_failed': {
        const nextState = event.type === 'activity_completed' ? 'completed' : 'failed'
        set({
          messages: replaceMessage(state.messages, messageId, (message) =>
            patchActivities(message, (activities) =>
              activities.map((activity) =>
                activity.id === event.activityId ? { ...activity, state: nextState } : activity,
              ),
            ),
          ),
        })
        break
      }
      case 'text_delta': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            text: message.text + event.delta,
          })),
        })
        break
      }
      case 'result': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            results: addResult(message.results, event.result),
          })),
        })
        break
      }
      case 'run_finished': {
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'complete',
          })),
        })
        break
      }
      case 'run_failed': {
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'failed',
            errorKey: event.errorKey,
            activities: message.activities.map((activity) =>
              activity.state === 'running' ? { ...activity, state: 'failed' as const } : activity,
            ),
          })),
        })
        break
      }
      case 'run_cancelled': {
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'cancelled',
            activities: message.activities.map((activity) =>
              activity.state === 'running' ? { ...activity, state: 'pending' as const } : activity,
            ),
          })),
        })
        break
      }
    }
    persist()
  },

  dispose: () => {
    if (activeRun) {
      activeRun.controller.abort()
      activeRun = null
    }
    releaseAllAttachmentPreviews()
    set({ messages: [], draft: '', pendingRunId: null, mode: 'closed' })
  },
}))

/** True while a mock response is being produced. */
export const selectIsProcessing = (state: AIChatState): boolean => state.pendingRunId !== null

/** Test-only seam: the store is a module singleton, exactly like the app has one. */
export function resetAIChatStore(): void {
  if (activeRun) {
    activeRun.controller.abort()
    activeRun = null
  }
  releaseAllAttachmentPreviews()
  adapter = mockAgentAdapter
  clearSnapshot()
  useAIChatStore.setState({
    mode: 'closed',
    ready: false,
    ownerAccountId: null,
    threadId: nextId('thread'),
    messages: [],
    draft: '',
    pendingRunId: null,
  })
}
