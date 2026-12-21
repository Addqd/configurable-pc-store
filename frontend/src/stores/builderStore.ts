import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { Product } from '../data/product'
import { characteristicNumber } from '../data/product'
import type { CompatibilityStatus } from '../api/generated/model'

export const BUILDER_CATEGORIES = ['cpu', 'mobo', 'gpu', 'ram', 'storage', 'psu', 'case', 'cooling'] as const
export type BuilderCategory = typeof BUILDER_CATEGORIES[number]
export type BuilderSelections = Record<BuilderCategory, Product | null>
export const CATEGORY_LABELS: Record<BuilderCategory, string> = {
  cpu: 'Процессор', mobo: 'Материнская плата', gpu: 'Видеокарта', ram: 'Оперативная память',
  storage: 'Накопитель', psu: 'Блок питания', case: 'Корпус', cooling: 'Охлаждение',
}
export const CATALOG_CATEGORY_MAP: Record<BuilderCategory, string> = {
  cpu: 'Процессоры', mobo: 'Материнские платы', gpu: 'Видеокарты', ram: 'Оперативная память',
  storage: 'Накопители', psu: 'Блоки питания', case: 'Корпуса', cooling: 'Охлаждение',
}
export const BUILDER_CATEGORY_KEYS: Record<BuilderCategory, string> = {
  cpu: 'builder.components.cpu', mobo: 'builder.components.mobo', gpu: 'builder.components.gpu',
  ram: 'builder.components.ram', storage: 'builder.components.storage', psu: 'builder.components.psu',
  case: 'builder.components.case', cooling: 'builder.components.cooling',
}
export function emptyBuilderSelections(): BuilderSelections {
  return { cpu: null, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null }
}

/** Stable identity of one configurator draft (two drafts may hold identical parts). */
export function createDraftId(): string {
  const globalCrypto = typeof crypto === 'undefined' ? undefined : crypto
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return `draft-${globalCrypto.randomUUID()}`
  }
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
export const countSelected = (selections: BuilderSelections) => BUILDER_CATEGORIES.filter(slot => selections[slot] !== null).length
export const calculateBuilderPrice = (selections: BuilderSelections) => BUILDER_CATEGORIES.reduce((sum, slot) => sum + (selections[slot]?.price ?? 0), 0)

function electricalWatts(product: Product | null, code: string): number | null {
  // Only a declared, finite, positive numeric characteristic counts as evidence.
  const watts = characteristicNumber(product, code)
  return watts !== null && watts > 0 && watts <= 1500 ? watts : null
}
export function estimateComponentPower(selections: BuilderSelections): number | null {
  const cpu = electricalWatts(selections.cpu, 'thermal_design_power_w')
  const gpu = electricalWatts(selections.gpu, 'max_power_draw_w')
  return cpu !== null && gpu !== null ? cpu + gpu : null
}

/**
 * Explicit compatibility lifecycle of the current configuration.
 *
 * `idle` is the absence of a verification (nothing has been checked for the
 * current selections yet). The other phases describe one explicit server check.
 */
export type CompatibilityPhase = 'checking' | 'compatible' | 'incompatible' | 'unknown' | 'failed'

export interface BuildVerification {
  /**
   * Identity of one verification attempt. It is allocated per Create Build and
   * never reused, so two attempts for the same configuration stay distinct.
   */
  requestId: number
  /** Exact selections the server answered for; any change invalidates it. */
  signature: string
  phase: CompatibilityPhase
  /** Per-check rows of the server verdict (empty while checking or failed). */
  checks: CompatibilityStatus[]
}

/** Stable identity of one configuration: two different parts never share it. */
export function selectionSignature(selections: BuilderSelections): string {
  return BUILDER_CATEGORIES.map(slot => `${slot}:${selections[slot]?.id ?? '-'}`).join('|')
}

interface BuilderState {
  selections: BuilderSelections
  editingBuildId: number | null
  /** Identity of this draft; a new empty/saved draft gets a distinct id. */
  draftId: string
  /** Monotonic revision incremented by every draft mutation. */
  revision: number
  /**
   * Account that owns the persisted draft (#8).
   *
   * `null` means a guest draft. It is stored next to the selections so a restored
   * draft can never be handed to a different account: the owner is compared after
   * the session is restored and a mismatch clears the draft.
   */
  draftOwnerAccountId: string | null
  verification: BuildVerification | null
  setProduct: (category: BuilderCategory, product: Product) => void
  removeProduct: (category: BuilderCategory) => void
  clearAll: () => void
  startNewBuild: () => void
  /** Claims an owner-less (guest) draft for the account that just signed in. */
  claimDraft: (accountId: string | null) => void
  /** Restore a saved configuration; its verification always starts from idle. */
  openSavedBuild: (selections: BuilderSelections, buildId: number) => void
  /**
   * Atomic application of a server-validated AI proposal/change set.
   *
   * One `set` replaces all eight slots without touching `editingBuildId` or
   * `draftOwnerAccountId`; the previous verification is reset because the
   * configuration changed. Never saves to PostgreSQL.
   */
  applyConfiguration: (selections: BuilderSelections) => void
  /** Allocates the identity of a new attempt and marks it as the pending one. */
  startVerification: (signature: string) => number
  /** Applies a response only for the still pending attempt it belongs to. */
  settleVerification: (requestId: number, signature: string, phase: Exclude<CompatibilityPhase, 'checking'>, checks: CompatibilityStatus[]) => boolean
  resetVerification: () => void
}

/**
 * Monotonic attempt counter of this store instance. It intentionally survives
 * resets: a cleared configuration must not let an old response look current.
 */
let lastVerificationRequestId = 0

/** A product is only restored when it still has the shape the configurator reads. */
export function restoredProduct(value: unknown): Product | null {
  if (!value || typeof value !== 'object') return null
  const product = value as Record<string, unknown>
  if (typeof product.id !== 'number' || !Number.isFinite(product.id)) return null
  if (typeof product.name !== 'string' || typeof product.category !== 'string') return null
  if (typeof product.price !== 'number' || !Number.isFinite(product.price) || product.price < 0) return null
  if (typeof product.slug !== 'string') return null
  return {
    ...(product as unknown as Product),
    // The cached DTO is stale by definition after a reload: the next purchase always
    // repeats the server compatibility check and re-reads the live product.
    specs: Array.isArray(product.specs)
      ? product.specs.filter((entry): entry is string => typeof entry === 'string')
      : [],
  }
}

/**
 * Sanitises the restored slice and keeps the store's own actions (#8).
 *
 * Anything that is not a well-formed draft degrades to the empty configurator, so
 * corrupt JSON, a tampered payload or an entry written by an older build can never
 * break the app. `verification` is never restored: a reopened draft starts
 * unverified and the next purchase repeats the server check.
 */
function mergePersistedDraft(persisted: unknown, current: BuilderState): BuilderState {
  const safe: BuilderState = { ...current, verification: null }
  if (!persisted || typeof persisted !== 'object') return safe
  const draft = persisted as Record<string, unknown>
  const selections = emptyBuilderSelections()
  const rawSelections = draft.selections
  if (rawSelections && typeof rawSelections === 'object') {
    for (const slot of BUILDER_CATEGORIES) {
      const product = restoredProduct((rawSelections as Record<string, unknown>)[slot])
      if (product !== null) selections[slot] = product
    }
  }
  const owner = draft.draftOwnerAccountId
  const editing = draft.editingBuildId
  return {
    ...safe,
    selections,
    editingBuildId: typeof editing === 'number' && Number.isSafeInteger(editing) ? editing : null,
    draftOwnerAccountId: typeof owner === 'string' && owner ? owner : null,
    draftId:
      typeof draft.draftId === 'string' && draft.draftId.length > 0
        ? draft.draftId
        : createDraftId(),
    revision:
      typeof draft.revision === 'number' && Number.isSafeInteger(draft.revision) && draft.revision >= 0
        ? draft.revision
        : 0,
  }
}

/** Only an unsaved in-memory draft belongs here; saved builds live on the server. */
export const useBuilderStore = create<BuilderState>()(persist((set, get) => ({
  selections: emptyBuilderSelections(), editingBuildId: null, draftOwnerAccountId: null, verification: null,
  draftId: createDraftId(), revision: 0,
  setProduct: (category, product) => {
    if (product.category !== CATALOG_CATEGORY_MAP[category] || !Number.isFinite(product.price) || product.price < 0) return
    set(state => ({ selections: { ...state.selections, [category]: product }, verification: null, revision: state.revision + 1 }))
  },
  removeProduct: category => set(state => ({ selections: { ...state.selections, [category]: null }, verification: null, revision: state.revision + 1 })),
  clearAll: () => set(state => ({ selections: emptyBuilderSelections(), editingBuildId: null, draftOwnerAccountId: null, verification: null, draftId: createDraftId(), revision: state.revision + 1 })),
  startNewBuild: () => set(state => ({ selections: emptyBuilderSelections(), editingBuildId: null, draftOwnerAccountId: null, verification: null, draftId: createDraftId(), revision: state.revision + 1 })),
  claimDraft: accountId => set(state => (state.draftOwnerAccountId === accountId ? state : { ...state, draftOwnerAccountId: accountId })),
  openSavedBuild: (selections, buildId) => set(state => ({ selections, editingBuildId: buildId, verification: null, draftId: createDraftId(), revision: state.revision + 1 })),
  applyConfiguration: selections => set(state => ({ selections, verification: null, revision: state.revision + 1 })),
  startVerification: signature => {
    lastVerificationRequestId += 1
    const requestId = lastVerificationRequestId
    set({ verification: { requestId, signature, phase: 'checking', checks: [] } })
    return requestId
  },
  settleVerification: (requestId, signature, phase, checks) => {
    const current = get().verification
    // Same configuration but a different attempt means an older response: it must
    // not settle the newer request, let alone one that was already reset.
    if (!current || current.requestId !== requestId || current.signature !== signature || current.phase !== 'checking') return false
    set({ verification: { ...current, phase, checks } })
    return true
  },
  resetVerification: () => set({ verification: null }),
}), {
  /**
   * Draft persistence for the current tab only (#8).
   *
   * `sessionStorage` is deliberate: the draft survives the full page reload that
   * `reloadAfterAuthChange()` performs after login/register, but it is not shared
   * with another tab and never outlives the browser session. Only the configuration
   * itself is stored — never a password, an access token or a compatibility verdict.
   */
  name: 'pc-builder-draft',
  storage: createJSONStorage(() => sessionStorage),
  // Bumping this discards drafts written by an older shape instead of guessing.
  version: 1,
  /**
   * Only the explicit draft slice is stored.
   *
   * `verification` is excluded on purpose: a restored configuration is always
   * unverified, so the next purchase repeats the server check.
   */
  partialize: state => ({
    selections: state.selections,
    editingBuildId: state.editingBuildId,
    draftOwnerAccountId: state.draftOwnerAccountId,
    draftId: state.draftId,
    revision: state.revision,
  }),
  /**
   * Rejects anything that is not a usable draft.
   *
   * Corrupt JSON, an unknown version or a tampered payload must degrade to an empty
   * configurator, never break the store. `merge` is the only hook that can both
   * sanitise the restored slice and keep the Zustand actions intact.
   */
  merge: (persisted, current) => {
    const restored = mergePersistedDraft(persisted, current)
    return restored
  },
}))
