import { create } from 'zustand'
import { z } from 'zod'
import type { SessionPhase } from '../../stores/accountStore'
import { getLanguage } from '../../i18n'
import {
  getAttachmentFile,
  releaseAllAttachmentPreviews,
  releaseAttachmentPreviews,
} from './attachments'
import { aguiAdapter, isAbortError } from './aguiAdapter'
import { chatResultSnapshotSchema, emptyDraftSnapshot } from './contracts'
import { latestAppliedSnapshotContext } from './undoProposal'
import type { ProposalAppliedReport } from './applyProposal'
import { useBuilderStore } from '../../stores/builderStore'
import { BUILDER_SLOTS } from './types'
import type {
  AgentAdapter,
  AgentActivity,
  AgentRunRequest,
  AgentUiEvent,
  ChatAttachment,
  ChatMessage,
  ChatMode,
  ChatResult,
  ConversationContextModel,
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

/**
 * The single definition of every persistence limit.
 *
 * The in-memory mutators and the snapshot schema read the same numbers, so a state
 * the application can build is always a state it can read back. With two separate
 * definitions a long conversation or a long draft produced a snapshot that the
 * reader then rejected — and threw away together with the whole history.
 */
export const AI_CHAT_LIMITS = {
  draft: 4000,
  messages: 100,
  messageText: 20000,
  attachments: 8,
  activities: 16,
  results: 8,
} as const

/* -------------------------------------------------------------------------- */
/* Snapshot schema — `sessionStorage` is untrusted input and is validated.     */
/* -------------------------------------------------------------------------- */

const activitySchema = z.object({
  id: z.string().min(1),
  agent: z.enum(['catalog', 'builder', 'value']),
  state: z.enum(['pending', 'running', 'completed', 'failed']),
  mode: z.enum(['agent', 'deterministic', 'preinvoked']).optional(),
  operation: z.string().max(80).nullable().optional(),
})

const attachmentSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['image', 'document']),
  name: z.string(),
  size: z.number().nonnegative(),
  mimeType: z.string(),
})

const resultSchema = chatResultSnapshotSchema

const messageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  createdAt: z.number(),
  text: z.string().max(AI_CHAT_LIMITS.messageText),
  attachments: z.array(attachmentSchema).max(AI_CHAT_LIMITS.attachments),
  activities: z.array(activitySchema).max(AI_CHAT_LIMITS.activities),
  results: z.array(resultSchema).max(AI_CHAT_LIMITS.results),
  status: z.enum(['pending', 'complete', 'failed', 'cancelled']),
  errorKey: z.string().max(120).optional(),
  activitiesOpen: z.boolean(),
  // Completed duration is additive: snapshots written before timing existed are
  // still accepted and simply restore without timing data.
  durationMs: z.number().finite().nonnegative().nullable().optional(),
  retryable: z.boolean().optional(),
  retryPrompt: z.string().max(AI_CHAT_LIMITS.messageText).nullable().optional(),
})

const snapshotSchema = z.object({
  version: z.literal(STORAGE_VERSION),
  ownerAccountId: z.string().nullable(),
  threadId: z.string().min(1),
  draft: z.string().max(AI_CHAT_LIMITS.draft),
  messages: z.array(messageSchema).max(AI_CHAT_LIMITS.messages),
  conversation: z
    .object({
      offeredProductIds: z.array(z.number().int().positive()).max(12),
      pendingProposalId: z.string().max(128).nullable(),
      pendingOperation: z
        .enum(['general', 'review', 'new_build', 'modify_slots', 'rollback'])
        .catch('general'),
      pendingAllowedSlots: z.array(z.string()).max(8),
      pendingRemovalAllowed: z.boolean(),
      applied: z.boolean(),
      lastTotalRub: z.number().nullable(),
    })
    .optional(),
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

/**
 * Transient server acknowledgement still pending for an already applied local
 * draft mutation.
 *
 * The local configuration is already changed; only the server-side registry
 * confirmation failed. This record lives in the application-level store so it
 * survives closing the chat and navigating to the configurator, and it is
 * memory-only: the confirmation token is never persisted in browser storage or
 * in the conversation history.
 */
export interface PendingProposalAcknowledgement {
  proposalId: string
  code: string
  priceChanged: boolean
  updatedTotalRub: number | null
  confirmationToken: string | null
  /** Exact report to resend — retrying never repeats the local mutation. */
  request: ProposalAppliedReport
  draftId: string | null
  /** True while one retry request is in flight (prevents duplicates). */
  retrying: boolean
}

export interface AIChatState {
  /** Presentation state only — not persisted, a reload starts from the launcher. */
  mode: ChatMode
  /** False until the session phase has resolved and the snapshot decision is made. */
  ready: boolean
  /**
   * True only when the session phase is definitive (`guest` or `authenticated`).
   *
   * While the session cannot be verified (`unavailable`) nothing may be written to
   * storage: a guest-owned snapshot written there would destroy the conversation a
   * signed-in visitor still has stored. The conversation stays in memory only.
   */
  sessionVerified: boolean
  /** Account the current conversation belongs to (`null` = guest). */
  ownerAccountId: string | null
  threadId: string
  messages: ChatMessage[]
  draft: string
  pendingRunId: string | null
  /** Bounded structured context of the last verified products/proposal. */
  conversation: ConversationContextModel
  /** Transient, memory-only pending server acknowledgement (never persisted). */
  pendingAcknowledgement: PendingProposalAcknowledgement | null

  open: () => void
  close: () => void
  expand: () => void
  collapse: () => void
  setDraft: (draft: string) => void
  toggleActivities: (messageId: string) => void
  /** Marks the pending proposal as actually applied (for the next turns). */
  markProposalApplied: (proposalId: string) => void
  /** Stores or clears the transient pending acknowledgement. */
  setPendingAcknowledgement: (ack: PendingProposalAcknowledgement | null) => void
  /**
   * Atomically claims the single retry slot. Returns the pending record when the
   * retry may start, or `null` when nothing is pending or one is already running.
   */
  beginAcknowledgementRetry: () => PendingProposalAcknowledgement | null
  /** Applies the retry outcome (`null` clears the transient state). */
  settleAcknowledgementRetry: (
    patch: Partial<PendingProposalAcknowledgement> | null,
  ) => void
  /** Loads the snapshot of this owner, or clears everything that belongs to another one. */
  hydrateFor: (phase: SessionPhase, accountId: string | null) => void
  /** Sends a message and starts one mock run. Returns the run id, or `null`. */
  send: (input: SendInput) => string | null
  /** Resubmits the original request of a failed capacity run once. */
  retryFailedRun: (messageId: string) => string | null
  cancelRun: () => void
  clearConversation: () => void
  applyEvent: (event: AgentUiEvent) => void
  dispose: () => void
}

/** One active run at a time, so the abort handle lives outside the store state. */
let activeRun: { runId: string; controller: AbortController } | null = null
/**
 * Monotonic start of the run whose answer is being produced. Kept separate from
 * `activeRun` so a cancellation still has a valid start when the terminal event
 * is reduced, and cleared as soon as the run settles.
 */
let runTiming: { runId: string; startedAt: number } | null = null
let adapter: AgentAdapter = aguiAdapter

function monotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

/**
 * Completed elapsed time of the settled run. Measured once with the monotonic
 * clock and never recalculated afterwards; `null` when no timing was recorded.
 */
function settleRunTiming(runId: string): number | null {
  const current = runTiming
  if (!current || current.runId !== runId) return null
  runTiming = null
  return Math.max(0, Math.round(monotonicNow() - current.startedAt))
}

/** Swaps the transport behind the adapter boundary (tests). */
export function setAgentAdapter(next: AgentAdapter | null): void {
  adapter = next ?? aguiAdapter
}

function emptyConversationContext(): ConversationContextModel {
  return {
    offeredProductIds: [],
    pendingProposalId: null,
    pendingOperation: 'general',
    pendingAllowedSlots: [],
    pendingRemovalAllowed: false,
    applied: false,
    lastTotalRub: null,
  }
}

function conversationFromMessages(messages: readonly ChatMessage[]): ConversationContextModel {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    for (const result of message.results) {
      if (result.kind === 'products' && result.products.length > 0) {
        return {
          ...emptyConversationContext(),
          offeredProductIds: result.products.slice(0, 12).map((item) => item.productId),
        }
      }
      if (result.kind === 'build_proposal') {
        return {
          ...emptyConversationContext(),
          pendingProposalId: result.proposal.proposalId,
          pendingOperation: result.proposal.operation ?? 'general',
          pendingAllowedSlots: result.proposal.allowedSlots ?? [],
          pendingRemovalAllowed: result.proposal.removalAllowed ?? false,
          lastTotalRub: result.proposal.totalPriceRub,
        }
      }
      if (result.kind === 'build_changeset') {
        return {
          ...emptyConversationContext(),
          pendingProposalId: result.changeset.proposalId,
          pendingOperation: result.changeset.operation ?? 'general',
          pendingAllowedSlots: result.changeset.allowedSlots ?? [],
          pendingRemovalAllowed: result.changeset.removalAllowed ?? false,
          lastTotalRub: result.changeset.totalAfter,
        }
      }
    }
  }
  return emptyConversationContext()
}

function draftSnapshotForRequest() {
  const { selections, editingBuildId, draftId, revision } = useBuilderStore.getState()
  const draft = emptyDraftSnapshot()
  for (const slot of BUILDER_SLOTS) {
    draft.slots[slot] = selections[slot]?.id ?? null
  }
  draft.editing_build_id = editingBuildId
  draft.draft_id = draftId
  draft.revision = revision
  const applied = latestAppliedSnapshotContext()
  return {
    draft,
    draftId,
    draftRevision: revision,
    previousSnapshot: applied?.previous ?? null,
    previousSnapshotPost: applied?.post ?? null,
  }
}

const assistantMessageId = (runId: string) => runId

/** Stops the run in flight, so no late event of it can reach a reset conversation. */
function abortActiveRun(): void {
  if (!activeRun) return
  activeRun.controller.abort()
  activeRun = null
}

function persist(): void {
  const { ready, sessionVerified, ownerAccountId, threadId, messages, draft, conversation } =
    useAIChatStore.getState()
  // Only a definitively resolved session may write: an unverified one must never
  // replace another owner's stored conversation.
  if (!ready || !sessionVerified) return
  writeSnapshot({
    version: STORAGE_VERSION,
    ownerAccountId,
    threadId,
    draft,
    // The persisted schema normalizes optional UI-only fields; the in-memory
    // message list is the same shape with optional defaults omitted.
    messages: messages as unknown as Snapshot['messages'],
    conversation,
  })
}

/**
 * Keeps the message list inside the persisted limit, dropping the oldest turns.
 * A dropped turn releases the previews of its attachments.
 */
function trimMessages(messages: ChatMessage[]): ChatMessage[] {
  if (messages.length <= AI_CHAT_LIMITS.messages) return messages
  // Drop whole turns so the list never starts with an orphaned answer.
  const excess = messages.length - AI_CHAT_LIMITS.messages
  const dropCount = excess % 2 === 0 ? excess : excess + 1
  const dropped = messages.slice(0, dropCount)
  releaseAttachmentPreviews(dropped.flatMap((message) => message.attachments.map((item) => item.id)))
  return messages.slice(dropCount)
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

/** Keep bounded structured context in sync with real, parsed results only. */
function conversationAfterResult(
  current: ConversationContextModel,
  result: ChatResult,
): ConversationContextModel {
  if (result.kind === 'products') {
    return {
      ...current,
      offeredProductIds: result.products.slice(0, 12).map((item) => item.productId),
    }
  }
  if (result.kind === 'build_proposal') {
    return {
      ...current,
      pendingProposalId: result.proposal.proposalId,
      pendingOperation: result.proposal.operation ?? 'general',
      pendingAllowedSlots: result.proposal.allowedSlots ?? [],
      pendingRemovalAllowed: result.proposal.removalAllowed ?? false,
      applied: false,
      lastTotalRub: result.proposal.totalPriceRub,
    }
  }
  if (result.kind === 'build_changeset') {
    return {
      ...current,
      pendingProposalId: result.changeset.proposalId,
      pendingOperation: result.changeset.operation ?? 'general',
      pendingAllowedSlots: result.changeset.allowedSlots ?? [],
      pendingRemovalAllowed: result.changeset.removalAllowed ?? false,
      applied: false,
      lastTotalRub: result.changeset.totalAfter,
    }
  }
  if (result.kind === 'unchanged') {
    return {
      ...current,
      lastTotalRub: result.totalRub ?? current.lastTotalRub,
    }
  }
  return current
}

export const useAIChatStore = create<AIChatState>()((set, get) => ({
  mode: 'closed',
  ready: false,
  sessionVerified: false,
  ownerAccountId: null,
  threadId: nextId('thread'),
  messages: [],
  draft: '',
  pendingRunId: null,
  conversation: emptyConversationContext(),
  pendingAcknowledgement: null,

  open: () => set({ mode: 'compact' }),
  close: () => set({ mode: 'closed' }),
  expand: () => set({ mode: 'expanded' }),
  collapse: () => set({ mode: 'compact' }),

  setDraft: (draft) => {
    set({ draft: draft.slice(0, AI_CHAT_LIMITS.draft) })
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

  markProposalApplied: (proposalId) => {
    const current = get().conversation
    set({
      conversation: {
        ...current,
        pendingProposalId: current.pendingProposalId ?? proposalId,
        applied: true,
      },
    })
    persist()
  },

  setPendingAcknowledgement: (ack) => {
    set({
      pendingAcknowledgement: ack ? { ...ack, retrying: ack.retrying === true } : null,
    })
  },

  beginAcknowledgementRetry: () => {
    const current = get().pendingAcknowledgement
    if (!current || current.retrying) return null
    const next: PendingProposalAcknowledgement = { ...current, retrying: true }
    set({ pendingAcknowledgement: next })
    return next
  },

  settleAcknowledgementRetry: (patch) => {
    if (patch === null) {
      set({ pendingAcknowledgement: null })
      return
    }
    const current = get().pendingAcknowledgement
    if (!current) return
    set({ pendingAcknowledgement: { ...current, ...patch, retrying: false } })
  },

  retryFailedRun: (messageId) => {
    const state = get()
    if (!state.ready || state.pendingRunId) return null
    const index = state.messages.findIndex((message) => message.id === messageId)
    if (index < 1) return null
    const failed = state.messages[index]
    const user = state.messages[index - 1]
    if (failed.role !== 'assistant' || user.role !== 'user') return null
    // The transient File of a photograph is released after processing. Retrying
    // an image request must never silently become a text-only request.
    const imageAttachment = user.attachments.find((item) => item.kind === 'image')
    if (imageAttachment && !getAttachmentFile(imageAttachment.id)) {
      set({
        messages: replaceMessage(state.messages, failed.id, (message) => ({
          ...message,
          errorKey: 'ai_chat.errors.imageReattachRequired',
          retryable: false,
        })),
      })
      persist()
      return null
    }
    const prompt = (failed.retryPrompt ?? user.text).trim()
    if (!prompt && !imageAttachment) return null
    const runId = nextId('run')
    const now = Date.now()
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
      durationMs: null,
      retryable: false,
      retryPrompt: null,
    }
    // Replace the failed placeholder in place: the visible conversation keeps a
    // single user turn and no duplicate history is sent to the model.
    const messages = state.messages.map((message, position) =>
      position === index ? assistantMessage : message,
    )
    const history = messages.slice(0, index - 1)
    set({ messages, pendingRunId: runId })
    persist()
    const controller = new AbortController()
    activeRun = { runId, controller }
    runTiming = { runId, startedAt: monotonicNow() }
    const { draft, draftId, draftRevision, previousSnapshot, previousSnapshotPost } =
      draftSnapshotForRequest()
    const request: AgentRunRequest = {
      runId,
      threadId: state.threadId,
      prompt,
      attachments: user.attachments,
      language: getLanguage(),
      history,
      draft,
      draftId,
      draftRevision,
      previousSnapshot,
      previousSnapshotPost,
      conversation: state.conversation,
    }
    void adapter
      .run(request, { signal: controller.signal, emit: (event) => get().applyEvent(event) })
      .catch((error: unknown) => {
        if (isAbortError(error) || controller.signal.aborted) {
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

  hydrateFor: (phase, accountId) => {
    // The session is still being resolved: show nothing that could belong to
    // somebody else, and leave storage untouched.
    if (phase === 'restoring') {
      if (get().ready) {
        abortActiveRun()
        set({
          ready: false,
          sessionVerified: false,
          messages: [],
          draft: '',
          pendingRunId: null,
          conversation: emptyConversationContext(),
          pendingAcknowledgement: null,
        })
      }
      return
    }

    // The session could not be verified (network or server problem). Nothing may be
    // shown or written: the stored conversation may belong to the signed-in visitor
    // and must survive this transient failure. The chat stays usable in memory.
    if (phase === 'unavailable') {
      const current = get()
      if (current.ready && current.ownerAccountId === null && !current.sessionVerified) return
      abortActiveRun()
      releaseAllAttachmentPreviews()
      set({
        ready: true,
        sessionVerified: false,
        ownerAccountId: null,
        threadId: nextId('thread'),
        messages: [],
        draft: '',
        pendingRunId: null,
        conversation: emptyConversationContext(),
        pendingAcknowledgement: null,
      })
      return
    }

    const owner = phase === 'authenticated' ? accountId : null
    const current = get()
    // Already resolved for this owner: a re-run of the effect must not reset a
    // live conversation or interrupt a running response.
    if (current.ready && current.sessionVerified && current.ownerAccountId === owner) return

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
        sessionVerified: true,
        ownerAccountId: owner,
        threadId: snapshot.threadId,
        messages,
        draft: snapshot.draft,
        pendingRunId: null,
        conversation: snapshot.conversation
          ? {
              offeredProductIds: snapshot.conversation.offeredProductIds,
              pendingProposalId: snapshot.conversation.pendingProposalId ?? null,
              pendingOperation:
                snapshot.conversation.pendingOperation as ConversationContextModel['pendingOperation'],
              pendingAllowedSlots:
                snapshot.conversation.pendingAllowedSlots as ConversationContextModel['pendingAllowedSlots'],
              pendingRemovalAllowed: snapshot.conversation.pendingRemovalAllowed ?? false,
              applied: snapshot.conversation.applied ?? false,
              lastTotalRub: snapshot.conversation.lastTotalRub ?? null,
            }
          : conversationFromMessages(messages),
      })
      return
    }

    // Never show another owner's history.
    abortActiveRun()
    releaseAllAttachmentPreviews()
    set({
      ready: true,
      sessionVerified: true,
      ownerAccountId: owner,
      threadId: nextId('thread'),
      messages: [],
      draft: '',
      pendingRunId: null,
      conversation: emptyConversationContext(),
      // An ownership change clears any pending confirmation token.
      pendingAcknowledgement: null,
    })
    if (snapshot) clearSnapshot()
  },

  send: ({ text, attachments = [] }) => {
    const state = get()
    if (!state.ready || state.pendingRunId) return null
    const prompt = text.trim().slice(0, AI_CHAT_LIMITS.messageText)
    if (!prompt && attachments.length === 0) return null

    const runId = nextId('run')
    const now = Date.now()
    const userMessage: ChatMessage = {
      id: nextId('msg'),
      role: 'user',
      createdAt: now,
      text: prompt,
      attachments: attachments.slice(0, AI_CHAT_LIMITS.attachments),
      activities: [],
      results: [],
      status: 'complete',
      activitiesOpen: false,
      durationMs: null,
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
      durationMs: null,
    }
    const history = state.messages
    set({
      messages: trimMessages([...history, userMessage, assistantMessage]),
      draft: '',
      pendingRunId: runId,
    })
    persist()

    const controller = new AbortController()
    activeRun = { runId, controller }
    // Execution timing starts with the submitted request, before any adapter or
    // provider work; the frontend text-reveal animation is never part of it.
    runTiming = { runId, startedAt: monotonicNow() }
    const { draft, draftId, draftRevision, previousSnapshot, previousSnapshotPost } =
      draftSnapshotForRequest()
    const request: AgentRunRequest = {
      runId,
      threadId: state.threadId,
      prompt,
      attachments: userMessage.attachments,
      language: getLanguage(),
      history,
      draft,
      draftId,
      draftRevision,
      previousSnapshot,
      previousSnapshotPost,
      conversation: state.conversation,
    }

    void adapter
      .run(request, { signal: controller.signal, emit: (event) => get().applyEvent(event) })
      .catch((error: unknown) => {
        if (isAbortError(error) || controller.signal.aborted) {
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
    abortActiveRun()
    get().applyEvent({ type: 'run_cancelled', runId })
  },

  clearConversation: () => {
    abortActiveRun()
    releaseAllAttachmentPreviews()
    set({
      messages: [],
      draft: '',
      pendingRunId: null,
      threadId: nextId('thread'),
      conversation: emptyConversationContext(),
      pendingAcknowledgement: null,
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
        const planned = (event.agents ?? []).slice(0, AI_CHAT_LIMITS.activities)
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
              if (known) {
                return activities.map((activity) =>
                  activity.id === event.activityId
                    ? { ...activity, state: 'running' as const }
                    : activity,
                )
              }
              const next: AgentActivity = {
                id: event.activityId,
                agent: event.agent,
                state: 'running' as const,
              }
              if (event.mode) next.mode = event.mode
              if (event.operation) next.operation = event.operation
              return [...activities, next].slice(-AI_CHAT_LIMITS.activities)
            }),
          ),
        })
        break
      }
      case 'activity_completed':
      case 'activity_failed': {
        const nextState = event.type === 'activity_completed' ? 'completed' : 'failed'
        const errorKind =
          event.type === 'activity_failed' ? event.errorKind : undefined
        const recovered =
          event.type === 'activity_failed' ? event.recovered === true : undefined
        set({
          messages: replaceMessage(state.messages, messageId, (message) =>
            patchActivities(message, (activities) =>
              activities.map((activity) =>
                activity.id === event.activityId
                  ? {
                      ...activity,
                      state: nextState,
                      ...(errorKind !== undefined ? { errorKind } : {}),
                      ...(recovered ? { recovered } : {}),
                    }
                  : activity,
              ),
            ),
          ),
        })
        break
      }
      case 'activity_removed': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) =>
            patchActivities(message, (activities) =>
              activities.filter((activity) => activity.id !== event.activityId),
            ),
          ),
        })
        break
      }
      case 'text_delta': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            text: (message.text + event.delta).slice(0, AI_CHAT_LIMITS.messageText),
          })),
        })
        break
      }
      case 'text_reset': {
        // Preliminary planning text emitted before a tool call is retracted so
        // the customer sees only the final coherent answer.
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            text: '',
          })),
        })
        break
      }
      case 'result': {
        set({
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            results: addResult(message.results, event.result).slice(-AI_CHAT_LIMITS.results),
          })),
          conversation: conversationAfterResult(state.conversation, event.result),
        })
        break
      }
      case 'run_finished': {
        const durationMs = settleRunTiming(event.runId)
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'complete',
            durationMs: message.durationMs ?? durationMs,
          })),
        })
        break
      }
      case 'run_failed': {
        const durationMs = settleRunTiming(event.runId)
        const index = state.messages.findIndex((item) => item.id === messageId)
        const userMessage = index > 0 ? state.messages[index - 1] : null
        const retryable =
          event.errorKey === 'ai_chat.errors.capacity' ||
          event.errorKey === 'ai_chat.errors.busy'
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'failed',
            errorKey: event.errorKey,
            retryable,
            retryPrompt: retryable
              ? (userMessage?.role === 'user' ? userMessage.text : null) ?? message.retryPrompt ?? null
              : null,
            durationMs: message.durationMs ?? durationMs,
            activities: message.activities.map((activity) =>
              activity.state === 'running' ? { ...activity, state: 'failed' as const } : activity,
            ),
          })),
        })
        break
      }
      case 'run_cancelled': {
        const durationMs = settleRunTiming(event.runId)
        set({
          pendingRunId: null,
          messages: replaceMessage(state.messages, messageId, (message) => ({
            ...message,
            status: 'cancelled',
            durationMs: message.durationMs ?? durationMs,
            activities: message.activities.map((activity) =>
              activity.state === 'running' ? { ...activity, state: 'pending' as const } : activity,
            ),
          })),
        })
        break
      }
    }
    // A streamed token is not a persistence event: writing the whole snapshot on
    // every token rewrites the same history dozens of times per answer and stalls the
    // tab. The text is stored when the turn settles (`run_finished` / `run_failed` /
    // `run_cancelled`), and a reload during streaming restores the turn as cancelled.
    if (event.type !== 'text_delta') persist()
  },

  dispose: () => {
    abortActiveRun()
    runTiming = null
    releaseAllAttachmentPreviews()
    set({ messages: [], draft: '', pendingRunId: null, mode: 'closed', pendingAcknowledgement: null })
  },
}))

/** True while a mock response is being produced. */
export const selectIsProcessing = (state: AIChatState): boolean => state.pendingRunId !== null

/** Test-only seam: the store is a module singleton, exactly like the app has one. */
export function resetAIChatStore(): void {
  abortActiveRun()
  runTiming = null
  releaseAllAttachmentPreviews()
  adapter = aguiAdapter
  clearSnapshot()
  useAIChatStore.setState({
    mode: 'closed',
    ready: false,
    sessionVerified: false,
    ownerAccountId: null,
    threadId: nextId('thread'),
    messages: [],
    draft: '',
    pendingRunId: null,
    conversation: emptyConversationContext(),
    pendingAcknowledgement: null,
  })
}
