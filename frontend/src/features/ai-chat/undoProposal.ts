import { currentSessionIdentity, type SessionIdentity } from '../../stores/accountStore'
import {
  BUILDER_CATEGORIES,
  useBuilderStore,
  type BuilderSelections,
} from '../../stores/builderStore'
import { BUILDER_SLOTS, type RunDraftSnapshot, type Slot } from './types'

/**
 * Session-scoped, account-isolated history of applied AI configurations.
 *
 * No database table is created: a bounded list (max 5) of pre-apply selections
 * lives in `sessionStorage`, tagged with the account id and the session epoch.
 * An entry is ignored and discarded as soon as the session/account changes.
 *
 * Each entry is bound to the exact applied change: the draft identity, the
 * revision before/after, the proposal identity and operation, and the expected
 * post-application selections. A rollback is only valid against the draft whose
 * current state still equals those post-application selections.
 */

export const UNDO_STORAGE_KEY = 'pc-builder-ai-undo'
export const MAX_UNDO_SNAPSHOTS = 5
const STORAGE_VERSION = 3

interface StoredSnapshot {
  version: typeof STORAGE_VERSION
  ownerAccountId: string | null
  generation: number
  editingBuildId: number | null
  draftId: string
  capturedAt: number
  slots: Record<Slot, number | null>
  postSlots: Record<Slot, number | null>
  /** Slots the registered proposal was authorized to change. */
  authorizedSlots: Slot[]
  /** Registered intended target values for those slots (null = authorized removal). */
  intendedSlots: Partial<Record<Slot, number | null>>
  intendedTotalRub: number | null
  revision: number
  postRevision: number
  proposalId: string | null
  operation: string | null
}

export interface UndoMeta {
  draftId?: string
  revision?: number
  postSelections?: BuilderSelections | null
  postRevision?: number
  proposalId?: string | null
  operation?: string | null
  authorizedSlots?: Slot[]
  intendedSlots?: Partial<Record<Slot, number | null>>
  intendedTotalRub?: number | null
}

/** Verified previously applied proposal of the current owner/draft. */
export interface AppliedProposalRecord {
  proposalId: string
  draftId: string
  editingBuildId: number | null
  authorizedSlots: Slot[]
  intendedSlots: Partial<Record<Slot, number | null>>
  intendedTotalRub: number | null
  postSlots: Record<Slot, number | null>
  operation: string | null
  postRevision: number
}

function sameIdentity(entry: StoredSnapshot, identity: SessionIdentity): boolean {
  return entry.ownerAccountId === identity.accountId && entry.generation === identity.generation
}

function emptySlots(): Record<Slot, number | null> {
  const slots = {} as Record<Slot, number | null>
  for (const slot of BUILDER_SLOTS) slots[slot] = null
  return slots
}

function slotsFromSelections(selections: BuilderSelections): Record<Slot, number | null> {
  const slots = emptySlots()
  for (const category of BUILDER_CATEGORIES) {
    const product = selections[category]
    if (product && Number.isSafeInteger(product.id) && product.id > 0) {
      slots[category] = product.id
    }
  }
  return slots
}

function sanitizeSlots(raw: unknown): Record<Slot, number | null> | null {
  if (!raw || typeof raw !== 'object') return null
  const slots = emptySlots()
  for (const slot of BUILDER_SLOTS) {
    const value = (raw as Record<string, unknown>)[slot]
    if (value === null || value === undefined) continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
    slots[slot] = value
  }
  return slots
}

function sanitizeAuthorizedSlots(raw: unknown): Slot[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((slot): slot is Slot => BUILDER_SLOTS.includes(slot as Slot)))]
}

function sanitizeIntendedSlots(raw: unknown): Partial<Record<Slot, number | null>> {
  if (!raw || typeof raw !== 'object') return {}
  const source = raw as Record<string, unknown>
  const result: Partial<Record<Slot, number | null>> = {}
  for (const slot of BUILDER_SLOTS) {
    if (!(slot in source)) continue
    const value = source[slot]
    if (value === null) {
      result[slot] = null
      continue
    }
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      result[slot] = value
    }
  }
  return result
}

function sanitize(entry: unknown): StoredSnapshot | null {
  if (!entry || typeof entry !== 'object') return null
  const raw = entry as Record<string, unknown>
  if (raw.version !== STORAGE_VERSION) return null
  const owner = raw.ownerAccountId
  if (owner !== null && typeof owner !== 'string') return null
  if (typeof raw.generation !== 'number' || !Number.isFinite(raw.generation)) return null
  const editing = raw.editingBuildId
  if (editing !== null && (typeof editing !== 'number' || !Number.isSafeInteger(editing))) return null
  if (typeof raw.draftId !== 'string' || raw.draftId.length === 0) return null
  const slots = sanitizeSlots(raw.slots)
  const postSlots = sanitizeSlots(raw.postSlots ?? raw.slots)
  if (!slots || !postSlots) return null
  const revision = raw.revision
  const postRevision = raw.postRevision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null
  if (
    typeof postRevision !== 'number' ||
    !Number.isSafeInteger(postRevision) ||
    postRevision < 0
  ) {
    return null
  }
  return {
    version: STORAGE_VERSION,
    ownerAccountId: owner ?? null,
    generation: raw.generation,
    editingBuildId: editing ?? null,
    draftId: raw.draftId,
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : 0,
    slots,
    postSlots,
    authorizedSlots: sanitizeAuthorizedSlots(raw.authorizedSlots),
    intendedSlots: sanitizeIntendedSlots(raw.intendedSlots),
    intendedTotalRub:
      typeof raw.intendedTotalRub === 'number' && Number.isFinite(raw.intendedTotalRub)
        ? raw.intendedTotalRub
        : null,
    revision,
    postRevision,
    proposalId: typeof raw.proposalId === 'string' ? raw.proposalId : null,
    operation: typeof raw.operation === 'string' ? raw.operation : null,
  }
}

function readStorage(): StoredSnapshot[] {
  if (typeof sessionStorage === 'undefined') return []
  try {
    const raw = sessionStorage.getItem(UNDO_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      sessionStorage.removeItem(UNDO_STORAGE_KEY)
      return []
    }
    return parsed.map(sanitize).filter((entry): entry is StoredSnapshot => entry !== null)
  } catch {
    return []
  }
}

function writeStorage(entries: StoredSnapshot[]): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(UNDO_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_UNDO_SNAPSHOTS)))
  } catch {
    // A blocked or full storage must never break applying a proposal.
  }
}

function loadOwned(): StoredSnapshot[] {
  const identity = currentSessionIdentity()
  const entries = readStorage()
  const owned = entries.filter((entry) => sameIdentity(entry, identity))
  if (owned.length !== entries.length) writeStorage(owned)
  return owned
}

/** Record the exact applied change: previous state, post state and identity. */
export function recordAppliedSnapshot(
  selections: BuilderSelections,
  editingBuildId: number | null,
  meta: UndoMeta = {},
): void {
  const identity = currentSessionIdentity()
  const entries = loadOwned()
  const storeState = useBuilderStore.getState()
  const preSlots = slotsFromSelections(selections)
  const postSlots = meta.postSelections
    ? slotsFromSelections(meta.postSelections)
    : { ...preSlots }
  const revision = meta.revision ?? storeState.revision ?? 0
  const authorizedSlots =
    meta.authorizedSlots ??
    BUILDER_SLOTS.filter((slot) => preSlots[slot] !== postSlots[slot])
  const intendedSlots: Partial<Record<Slot, number | null>> = {}
  if (meta.intendedSlots) {
    for (const slot of authorizedSlots) {
      if (slot in meta.intendedSlots) intendedSlots[slot] = meta.intendedSlots[slot] ?? null
    }
  } else {
    for (const slot of authorizedSlots) intendedSlots[slot] = postSlots[slot] ?? null
  }
  entries.push({
    version: STORAGE_VERSION,
    ownerAccountId: identity.accountId,
    generation: identity.generation,
    editingBuildId,
    draftId: meta.draftId ?? storeState.draftId ?? '',
    capturedAt: Date.now(),
    slots: preSlots,
    postSlots,
    authorizedSlots,
    intendedSlots,
    intendedTotalRub:
      meta.intendedTotalRub !== undefined ? meta.intendedTotalRub : null,
    revision,
    postRevision: meta.postRevision ?? revision + 1,
    proposalId: meta.proposalId ?? null,
    operation: meta.operation ?? null,
  })
  writeStorage(entries.slice(-MAX_UNDO_SNAPSHOTS))
}

/**
 * Previously applied proposal of the current owner (session identity checked)
 * and the current draft. Returns null when it belongs to another owner, another
 * draft, or was never applied.
 */
export function findAppliedProposal(
  proposalId: string,
  currentDraftId: string | null | undefined,
): AppliedProposalRecord | null {
  if (!proposalId) return null
  const entries = loadOwned()
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry.proposalId !== proposalId) continue
    if (entry.draftId && currentDraftId && entry.draftId !== currentDraftId) continue
    return {
      proposalId,
      draftId: entry.draftId,
      editingBuildId: entry.editingBuildId,
      authorizedSlots: entry.authorizedSlots,
      intendedSlots: entry.intendedSlots,
      intendedTotalRub: entry.intendedTotalRub,
      postSlots: entry.postSlots,
      operation: entry.operation,
      postRevision: entry.postRevision,
    }
  }
  return null
}

/** True when an applied record exists for this proposal under another draft/owner. */
export function hasForeignAppliedProposal(proposalId: string, currentDraftId: string | null): boolean {
  if (!proposalId) return false
  return loadOwned().some(
    (entry) => entry.proposalId === proposalId && Boolean(currentDraftId) && entry.draftId !== currentDraftId,
  )
}

/** Latest pre-apply snapshot of the current session, as ids for the AG-UI request. */
export function latestAppliedSnapshot(): RunDraftSnapshot | null {
  const entries = loadOwned()
  const entry = entries[entries.length - 1]
  if (!entry) return null
  return {
    slots: { ...entry.slots },
    editing_build_id: entry.editingBuildId,
    draft_id: entry.draftId,
    revision: entry.revision,
  }
}

/** Expected post-application snapshot that a rollback must still match. */
export function latestAppliedSnapshotPost(): RunDraftSnapshot | null {
  const entries = loadOwned()
  const entry = entries[entries.length - 1]
  if (!entry) return null
  return {
    slots: { ...entry.postSlots },
    editing_build_id: entry.editingBuildId,
    draft_id: entry.draftId,
    revision: entry.postRevision,
  }
}

export interface AppliedSnapshotContext {
  previous: RunDraftSnapshot
  post: RunDraftSnapshot
  proposalId: string | null
  operation: string | null
}

export function latestAppliedSnapshotContext(): AppliedSnapshotContext | null {
  const entries = loadOwned()
  const entry = entries[entries.length - 1]
  if (!entry) return null
  return {
    previous: {
      slots: { ...entry.slots },
      editing_build_id: entry.editingBuildId,
      draft_id: entry.draftId,
      revision: entry.revision,
    },
    post: {
      slots: { ...entry.postSlots },
      editing_build_id: entry.editingBuildId,
      draft_id: entry.draftId,
      revision: entry.postRevision,
    },
    proposalId: entry.proposalId,
    operation: entry.operation,
  }
}

export function hasAppliedSnapshot(): boolean {
  return loadOwned().length > 0
}

export function undoSnapshotCount(): number {
  return loadOwned().length
}

export function clearUndoSnapshots(): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(UNDO_STORAGE_KEY)
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
