/**
 * PC Builder AI — typed model of the Phase 1 chat feature.
 *
 * These types are **this feature's own UI model**, not the AG-UI wire protocol.
 * Phase 2 will connect a CopilotKit v2 / AG-UI runtime behind `AgentAdapter`; the
 * mapping table below documents how the official AG-UI events are expected to
 * produce these internal events, so no custom type is ever presented as AG-UI:
 *
 *   AG-UI `RUN_STARTED`            → `run_started`
 *   AG-UI `STEP_STARTED` / tool run → `activity_started`   (agent resolved from the step)
 *   AG-UI `STEP_FINISHED`          → `activity_completed`
 *   AG-UI `RUN_ERROR`              → `activity_failed` + `run_failed`
 *   AG-UI `TEXT_MESSAGE_CONTENT`   → `text_delta`
 *   AG-UI `TOOL_CALL_RESULT`       → `result`              (payload mapped to `ChatResult`)
 *   AG-UI `RUN_FINISHED`           → `run_finished`
 *
 * No AG-UI runtime, endpoint or network transport exists in Phase 1.
 */

/** The three specialised agents of the future UXO. */
export type AgentId = 'catalog' | 'builder' | 'value'

export type ChatRole = 'user' | 'assistant'

/** Closed = only the launcher is visible, compact = floating window, expanded = centred dialog. */
export type ChatMode = 'closed' | 'compact' | 'expanded'

/**
 * Attachment contract.
 *
 * `image` is the only kind Phase 1 accepts. `document` is a prepared placeholder
 * for a later phase (PDF and similar): the UI already switches on `kind`, but no
 * document is selected, validated, previewed or uploaded here.
 */
export type AttachmentKind = 'image' | 'document'

/**
 * Attachment metadata. Deliberately carries **no** file content, no object URL and
 * no data URL: only this metadata is ever persisted, and an object URL lives in the
 * in-memory registry of `attachments.ts` until it is revoked.
 */
export interface ChatAttachment {
  id: string
  kind: AttachmentKind
  name: string
  size: number
  mimeType: string
}

/** A demonstrational catalog position. Never a live catalog fact. */
export interface DemoProduct {
  id: string
  /** Model name, shown verbatim in both languages. */
  name: string
  /** Localization key of the category label. */
  categoryKey: string
  specs: string[]
  priceRub: number
}

/** One summary tile of the suggested configuration. */
export interface DemoBuildSlot {
  id: string
  labelKey: string
  valueKey: string
  tone: 'default' | 'success'
}

/** One demonstrational component of the suggested configuration. */
export interface DemoBuildItem {
  id: string
  roleKey: string
  name: string
  priceRub: number
}

/** A demonstrational configuration suggestion. Not applied to the configurator. */
export interface DemoBuild {
  id: string
  titleKey: string
  slots: DemoBuildSlot[]
  items: DemoBuildItem[]
  totalRub: number
}

/** Structured result a mock (or, later, a real) agent can attach to its answer. */
export type ChatResult =
  | { kind: 'build'; id: string; build: DemoBuild }
  | { kind: 'products'; id: string; products: DemoProduct[] }

export type AgentActivityState = 'pending' | 'running' | 'completed' | 'failed'

/**
 * One visible agent step. It carries identity and state only — the human-readable
 * label is derived from `agent` + `state` through localization, so no prompt,
 * chain-of-thought, tool argument or framework identifier can ever be shown.
 */
export interface AgentActivity {
  id: string
  agent: AgentId
  state: AgentActivityState
}

export type ChatMessageStatus = 'pending' | 'complete' | 'failed' | 'cancelled'

export interface ChatMessage {
  id: string
  role: ChatRole
  createdAt: number
  text: string
  attachments: ChatAttachment[]
  activities: AgentActivity[]
  results: ChatResult[]
  status: ChatMessageStatus
  /** Localization key of the failure note, when `status === 'failed'`. */
  errorKey?: string
  /** Whether the activity section of this message is expanded. */
  activitiesOpen: boolean
}

/** Internal UI events the presentation layer reduces into a message. */
export type AgentUiEvent =
  | { type: 'run_started'; runId: string; agents?: AgentId[] }
  | { type: 'activity_started'; runId: string; activityId: string; agent: AgentId }
  | { type: 'activity_completed'; runId: string; activityId: string }
  | { type: 'activity_failed'; runId: string; activityId: string }
  | { type: 'text_delta'; runId: string; delta: string }
  | { type: 'result'; runId: string; result: ChatResult }
  | { type: 'run_finished'; runId: string }
  | { type: 'run_failed'; runId: string; errorKey: string }
  | { type: 'run_cancelled'; runId: string }

/** Everything an adapter needs for one run. No transport detail leaks into the UI. */
export interface AgentRunRequest {
  runId: string
  /** Stable id of the conversation, so a future runtime can resume a thread. */
  threadId: string
  prompt: string
  attachments: ChatAttachment[]
  language: string
  /** Previous messages, oldest first, without the assistant placeholder of this run. */
  history: readonly ChatMessage[]
}

export interface AgentRunContext {
  /** Aborted when the visitor cancels the run or the conversation is disposed. */
  signal: AbortSignal
  emit: (event: AgentUiEvent) => void
}

/**
 * The one boundary between the chat UI and whatever produces answers.
 *
 * Phase 1 ships the deterministic `createMockAgentAdapter`; Phase 2 substitutes an
 * implementation backed by CopilotKit v2 / AG-UI without touching any component.
 */
export interface AgentAdapter {
  readonly id: string
  run(request: AgentRunRequest, context: AgentRunContext): Promise<void>
}
