import { currentSessionIdentity, type SessionIdentity } from '../../stores/accountStore'
import {
  BUILDER_CATEGORIES,
  type BuilderSelections,
} from '../../stores/builderStore'
import { BUILDER_SLOTS, type RunDraftSnapshot, type Slot } from './types'

/**
 * Session-scoped, account-isolated history of applied AI configurations.
 *
 * No database table is created: a bounded list (max 5) of pre-apply selections
 * lives in `sessionStorage`, tagged with the account id and the session epoch.
 * An entry is ignored and discarded as soon as the session/account changes.
 */

export const UNDO_STORAGE_KEY = 'pc-builder-ai-undo'
export const MAX_UNDO_SNAPSHOTS = 5
const STORAGE_VERSION = 1

interface StoredSnapshot {
  version: typeof STORAGE_VERSION
  ownerAccountId: string | null
  generation: number
  editingBuildId: number | null
  capturedAt: number
  slots: Record<Slot, number | null>
}

function sameIdentity(entry: StoredSnapshot, identity: SessionIdentity): boolean {
  return entry.ownerAccountId === identity.accountId && entry.generation === identity.generation
}

function emptySlots(): Record<Slot, number | null> {
  const slots = {} as Record<Slot, number | null>
  for (const slot of BUILDER_SLOTS) slots[slot] = null
  return slots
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
  const rawSlots = raw.slots
  if (!rawSlots || typeof rawSlots !== 'object') return null
  const slots = emptySlots()
  for (const slot of BUILDER_SLOTS) {
    const value = (rawSlots as Record<string, unknown>)[slot]
    if (value === null) continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
    slots[slot] = value
  }
  return {
    version: STORAGE_VERSION,
    ownerAccountId: owner ?? null,
    generation: raw.generation,
    editingBuildId: editing ?? null,
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : 0,
    slots,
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

/** Record the selections that existed right before an AI change is applied. */
export function recordAppliedSnapshot(
  selections: BuilderSelections,
  editingBuildId: number | null,
): void {
  const identity = currentSessionIdentity()
  const entries = loadOwned()
  const slots = emptySlots()
  for (const category of BUILDER_CATEGORIES) {
    const product = selections[category]
    if (product && Number.isSafeInteger(product.id) && product.id > 0) {
      slots[category] = product.id
    }
  }
  entries.push({
    version: STORAGE_VERSION,
    ownerAccountId: identity.accountId,
    generation: identity.generation,
    editingBuildId,
    capturedAt: Date.now(),
    slots,
  })
  writeStorage(entries.slice(-MAX_UNDO_SNAPSHOTS))
}

/** Latest pre-apply snapshot of the current session, as ids for the AG-UI request. */
export function latestAppliedSnapshot(): RunDraftSnapshot | null {
  const entries = loadOwned()
  const entry = entries[entries.length - 1]
  if (!entry) return null
  return { slots: { ...entry.slots }, editing_build_id: entry.editingBuildId }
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
