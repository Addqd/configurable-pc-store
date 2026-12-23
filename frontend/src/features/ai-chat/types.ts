/**
 * PC Builder AI — typed UI model of the UXO chat feature.
 *
 * These types are the feature's own UI model, derived from validated backend
 * DTOs. The wire transport is AG-UI; official events are mapped in
 * `aguiAdapter.ts` to the internal `AgentUiEvent` union below.
 */

export const BUILDER_SLOTS = [
  'cpu',
  'mobo',
  'gpu',
  'ram',
  'storage',
  'psu',
  'case',
  'cooling',
] as const

export type Slot = (typeof BUILDER_SLOTS)[number]

/** The three specialised agents of UXO. Only actually invoked ones are shown. */
export type AgentId = 'catalog' | 'builder' | 'value'

/** Specialist identity of the administrative assistant (BAO). */
export type BaoAgentId = 'search' | 'analysis' | 'editor'

/** Every specialist identity that the shared activity presentation can label. */
export type ChatAgentId = AgentId | BaoAgentId

export type ChatRole = 'user' | 'assistant'

/** Closed = only the launcher is visible, compact = floating window, expanded = centred dialog. */
export type ChatMode = 'closed' | 'compact' | 'expanded'

export type AttachmentKind = 'image' | 'document'

export interface ChatAttachment {
  id: string
  kind: AttachmentKind
  name: string
  size: number
  mimeType: string
}

export type Availability = 'in_stock' | 'out_of_stock' | 'unknown'
export type CompatibilityOverall = 'compatible' | 'incompatible' | 'unknown'
export type ApplyMode = 'fill_empty' | 'review_replacements' | 'replace_all_with_confirmation'
export type ChangeOperation = 'add' | 'replace' | 'remove'
/** Deterministic authorization bound to a proposal/change set. */
export type AuthorizedOperation = 'general' | 'review' | 'new_build' | 'modify_slots' | 'rollback'
export type ValidationErrorCode =
  | 'ok'
  | 'malformed_proposal'
  | 'unauthorized_operation'
  | 'stale_proposal'
  | 'changed_draft'
  | 'changed_price'
  | 'unavailable_product'
  | 'invalid_category'
  | 'compatibility_failure'
  | 'budget_exceeded'
  | 'proposal_expired'

/** Structured product characteristic carried from the validated catalog record. */
export interface ProductCharacteristicModel {
  code: string
  name: string
  dataType: string
  editor?: string | null
  unit?: string | null
  value?: unknown
  options?: Array<{ optionId: number | null; value: string; quantity: number }>
  displayValue: string
  showInShort: boolean
  showInDetails: boolean
}

/** One real catalog product, validated from a backend `ProductReference`. */
export interface ProductCardModel {
  productId: number
  slug: string
  name: string
  categorySlug: string
  categoryName: string | null
  productTypeName: string | null
  manufacturerName: string | null
  imageUrl: string
  priceRub: number
  shortSpecs: string[]
  isActive: boolean
  availability: Availability
  stockQuantity: number | null
  productUrl: string
  /** Complete verified characteristics for configurator specs/power estimation. */
  characteristics?: ProductCharacteristicModel[]
}

export interface CompatibilityDetail {
  slot: string | null
  productId: number | null
  productName: string | null
  code: string | null
  name: string | null
  unit: string | null
  displayValue: string | null
}

export interface CompatibilityItem {
  check: string
  slot: string | null
  productId: number | null
  productName: string | null
  status: CompatibilityOverall
  message: string | null
  code?: string | null
  details: CompatibilityDetail[]
}

export interface CompatibilityReportModel {
  overallStatus: CompatibilityOverall
  items: CompatibilityItem[]
  checkedProductIds: number[]
  source: 'backend'
  /** Whether the server check actually ran. */
  checked?: boolean
  /** Whether all eight slots were covered by the check. */
  complete?: boolean
  missingSlots?: Slot[]
}

export interface ProposedSlotModel {
  slot: Slot
  /** Authoritative product id even when presentation metadata is unavailable. */
  productId: number | null
  product: ProductCardModel | null
}

export interface BuildProposalModel {
  proposalId: string
  title: string
  reason: string
  items: ProposedSlotModel[]
  missingSlots: Slot[]
  totalPriceRub: number
  compatibility: CompatibilityReportModel | null
  baselineSignature: string
  applyMode: ApplyMode
  editingBuildId: number | null
  /** Explicit customer maximum this proposal was built against, if any. */
  budgetMaxRub?: number | null
  /** Deterministic authorization: a model cannot widen these slots. */
  operation?: AuthorizedOperation
  allowedSlots?: Slot[]
  removalAllowed?: boolean
  draftId?: string | null
  draftRevision?: number | null
}

export interface BuildChangeModel {
  slot: Slot
  operation: ChangeOperation
  oldProductId: number | null
  newProductId: number | null
  oldProduct: ProductCardModel | null
  newProduct: ProductCardModel | null
  reason: string
}

export interface BuildChangeSetModel {
  proposalId: string
  title: string
  reason: string
  baselineSignature: string
  changes: BuildChangeModel[]
  totalBefore: number | null
  totalAfter: number | null
  compatibility: CompatibilityReportModel | null
  reversalOf: string | null
  applyMode: ApplyMode
  /** Explicit customer maximum the resulting configuration was checked against. */
  budgetMaxRub?: number | null
  outcome?: 'changes' | 'unchanged'
  unchangedMessage?: string | null
  operation?: AuthorizedOperation
  allowedSlots?: Slot[]
  removalAllowed?: boolean
  draftId?: string | null
  draftRevision?: number | null
}

/** Structured results a real specialist result can attach to an answer. */
export type ChatResult =
  | { kind: 'products'; id: string; products: ProductCardModel[] }
  | { kind: 'build_proposal'; id: string; proposal: BuildProposalModel }
  | { kind: 'build_changeset'; id: string; changeset: BuildChangeSetModel }
  | { kind: 'compatibility_report'; id: string; report: CompatibilityReportModel }
  | { kind: 'unchanged'; id: string; message: string | null; totalRub: number | null }

export type AgentActivityState = 'pending' | 'running' | 'completed' | 'failed'

export type AgentActivityMode = 'agent' | 'deterministic' | 'preinvoked'

export interface AgentActivity {
  id: string
  agent: AgentId
  state: AgentActivityState
  /** Allowlisted backend failure kind; raw exception text is never present. */
  errorKind?: string | null
  /**
   * True when a validated result was preserved despite this execution failure
   * (for example a recovered proposal after a malformed final answer).
   */
  recovered?: boolean
  /**
   * Truthful execution mode: a real specialist agent invocation, a deterministic
   * arithmetic Value operation (no agent call), or a real specialist invoked
   * server-side before the visible stream began.
   */
  mode?: AgentActivityMode
  /** Deterministic Value operation name (never an agent claim). */
  operation?: string | null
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
  errorKey?: string
  /** Manual retry metadata for a localized capacity/overload retry action. */
  retryable?: boolean
  retryPrompt?: string | null
  activitiesOpen: boolean
  /**
   * Completed elapsed execution time of this answer's run in milliseconds.
   * Measured once between request submission and run finish/fail/cancel, stored
   * as a stable value and preserved with the restored conversation. `null` for
   * messages without timing data (history from older sessions, interrupted runs).
   */
  durationMs?: number | null
}

/** Internal UI events the presentation layer reduces into a message. */
export type AgentUiEvent =
  | { type: 'run_started'; runId: string; agents?: AgentId[] }
  | {
      type: 'activity_started'
      runId: string
      activityId: string
      agent: AgentId
      mode?: AgentActivityMode
      operation?: string | null
    }
  | { type: 'activity_completed'; runId: string; activityId: string }
  | {
      type: 'activity_failed'
      runId: string
      activityId: string
      errorKind?: string | null
      recovered?: boolean
    }
  | { type: 'activity_removed'; runId: string; activityId: string }
  | { type: 'text_delta'; runId: string; delta: string }
  /** Retracts preliminary planning text emitted before a tool call. */
  | { type: 'text_reset'; runId: string }
  | { type: 'result'; runId: string; result: ChatResult }
  | { type: 'run_finished'; runId: string }
  | { type: 'run_failed'; runId: string; errorKey: string }
  | { type: 'run_cancelled'; runId: string }

/** Draft ids the chat sends to the server for validation (never a raw product object). */
export interface RunDraftSnapshot {
  slots: Record<Slot, number | null>
  editing_build_id: number | null
  draft_id?: string | null
  revision?: number | null
}

/** Bounded structured conversational context forwarded to the server. */
export interface ConversationContextModel {
  offeredProductIds: number[]
  pendingProposalId: string | null
  pendingOperation: AuthorizedOperation
  pendingAllowedSlots: Slot[]
  pendingRemovalAllowed: boolean
  applied: boolean
  lastTotalRub: number | null
}

/** Everything an adapter needs for one run. */
export interface AgentRunRequest {
  runId: string
  threadId: string
  prompt: string
  attachments: ChatAttachment[]
  language: string
  /** Previous messages, oldest first, without the assistant placeholder of this run. */
  history: readonly ChatMessage[]
  /** Validated ids of the current configurator draft. */
  draft?: RunDraftSnapshot | null
  draftId?: string | null
  draftRevision?: number | null
  /** Validated ids of the latest pre-apply snapshot for rollback proposals. */
  previousSnapshot?: RunDraftSnapshot | null
  /** Expected post-application state the previous snapshot belongs to. */
  previousSnapshotPost?: RunDraftSnapshot | null
  conversation?: ConversationContextModel | null
}

export interface AgentRunContext {
  signal: AbortSignal
  emit: (event: AgentUiEvent) => void
}

export interface AgentAdapter {
  readonly id: string
  run(request: AgentRunRequest, context: AgentRunContext): Promise<void>
}
