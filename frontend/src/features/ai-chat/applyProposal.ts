import type { Product } from '../../data/product'
import {
  BUILDER_CATEGORIES,
  CATALOG_CATEGORY_MAP,
  emptyBuilderSelections,
  restoredProduct,
  selectionSignature,
  useBuilderStore,
  type BuilderSelections,
} from '../../stores/builderStore'
import { recordAppliedSnapshot } from './undoProposal'
import {
  BUILDER_SLOTS,
  type AuthorizedOperation,
  type BuildChangeSetModel,
  type BuildProposalModel,
  type ProductCardModel,
  type Slot,
  type ValidationErrorCode,
} from './types'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'

/** Explicit, structured apply outcomes shown to the user. */
export type ApplyOutcome =
  | { status: 'applied'; replaced: ConflictEntry[] }
  | { status: 'unchanged' }
  | { status: 'stale' }
  | {
      status: 'needs_confirmation'
      conflicts: ConflictEntry[]
      replaceAll: boolean
      /** Exact validated target shown to the user; never recomputed later. */
      target: ApplyTarget
    }
  | { status: 'invalid'; code: ValidationErrorCode; reasons: string[] }
  | {
      status: 'failed'
      errorKind: 'validation_service' | 'network' | 'authorization'
      errorKey: string
    }

export type ApplyRootCause =
  | 'unchanged'
  | 'stale'
  | 'unauthorized'
  | 'malformed'
  | 'changed_price'

export interface ConflictEntry {
  slot: Slot
  operation: 'replace' | 'remove'
  oldProduct: ProductCardModel | null
  newProduct: ProductCardModel | null
}

export interface ApplyTarget {
  proposalId: string
  baselineSignature: string
  applyMode: BuildProposalModel['applyMode']
  totalPriceRub: number | null
  slots: Record<Slot, number | null>
  conflicts: ConflictEntry[]
  replaceAll: boolean
  stale?: boolean
  /** Explicit customer maximum the proposal was built under, if any. */
  budgetMaxRub?: number | null
  operation?: AuthorizedOperation
  allowedSlots?: Slot[]
  removalAllowed?: boolean
  draftId?: string | null
  baseRevision?: number
  unauthorized?: boolean
  malformed?: boolean
}

function productCard(product: Product): ProductCardModel {
  return {
    productId: product.id,
    slug: product.slug,
    name: product.name,
    categorySlug: product.categorySlug ?? '',
    categoryName: product.category,
    productTypeName: product.type,
    manufacturerName: product.manufacturer,
    imageUrl: product.image,
    priceRub: product.price,
    shortSpecs: product.shortSpecs ?? product.specs,
    isActive: product.isActive ?? true,
    availability: product.isActive === false ? 'out_of_stock' : 'unknown',
    stockQuantity: null,
    productUrl: `/products/${product.slug}`,
  }
}

function currentSlots(selections: BuilderSelections): Record<Slot, number | null> {
  const slots = {} as Record<Slot, number | null>
  for (const slot of BUILDER_SLOTS) slots[slot] = selections[slot]?.id ?? null
  return slots
}

export function slotsSignature(slots: Record<Slot, number | null>): string {
  return BUILDER_SLOTS.map((slot) => `${slot}:${slots[slot] ?? '-'}`).join('|')
}

function slotsEqual(a: Record<Slot, number | null>, b: Record<Slot, number | null>): boolean {
  return BUILDER_SLOTS.every((slot) => (a[slot] ?? null) === (b[slot] ?? null))
}

/**
 * True when applying the target would actually change the current draft.
 * A proposal that only repeats the already selected slots has nothing to apply
 * and must not trigger navigation or be reported as applied.
 */
export function targetHasChanges(target: ApplyTarget): boolean {
  if (target.stale || target.unauthorized || target.malformed) return false
  const selections = useBuilderStore.getState().selections
  const current = currentSlots(selections)
  return !slotsEqual(current, target.slots)
}

function conflictsFor(
  selections: BuilderSelections,
  targetSlots: Record<Slot, number | null>,
  incoming?: Map<number, ProductCardModel>,
): ConflictEntry[] {
  const conflicts: ConflictEntry[] = []
  for (const slot of BUILDER_SLOTS) {
    const current = selections[slot]
    const nextId = targetSlots[slot]
    if (!current || nextId === current.id) continue
    conflicts.push({
      slot,
      operation: nextId === null ? 'remove' : 'replace',
      oldProduct: productCard(current),
      newProduct: nextId !== null ? incoming?.get(nextId) ?? null : null,
    })
  }
  return conflicts
}

function slotChangeAuthorized(
  operation: AuthorizedOperation,
  allowedSlots: readonly Slot[],
  slot: Slot,
  nextId: number | null,
  removalAllowed: boolean,
): { allowed: boolean; preserve: boolean } {
  if (nextId === null) {
    // A missing/null component in a partial proposal preserves the existing one
    // unless removal was explicitly authorized for this operation.
    if (!removalAllowed) return { allowed: true, preserve: true }
    if (operation === 'modify_slots' && allowedSlots.length > 0 && !allowedSlots.includes(slot)) {
      return { allowed: false, preserve: false }
    }
    return { allowed: true, preserve: false }
  }
  if (operation === 'general' || operation === 'review') {
    return { allowed: false, preserve: false }
  }
  if (operation === 'modify_slots' && allowedSlots.length > 0 && !allowedSlots.includes(slot)) {
    return { allowed: false, preserve: false }
  }
  return { allowed: true, preserve: false }
}

export function targetFromProposal(proposal: BuildProposalModel): ApplyTarget {
  const state = useBuilderStore.getState()
  const selections = state.selections
  const current = currentSlots(selections)
  const slots: Record<Slot, number | null> = { ...current }
  const incoming = new Map<number, ProductCardModel>()
  const operation: AuthorizedOperation = proposal.operation ?? 'review'
  const allowedSlots = proposal.allowedSlots ?? []
  const removalAllowed = proposal.removalAllowed ?? false
  let unauthorized = false

  for (const item of proposal.items) {
    if (!BUILDER_SLOTS.includes(item.slot)) continue
    const nextId = item.productId ?? item.product?.productId ?? null
    if (item.product) incoming.set(item.product.productId, item.product)
    const decision = slotChangeAuthorized(
      operation,
      allowedSlots,
      item.slot,
      nextId,
      removalAllowed,
    )
    if (!decision.allowed) {
      if ((current[item.slot] ?? null) !== nextId) unauthorized = true
      continue
    }
    if (decision.preserve) continue
    slots[item.slot] = nextId
  }

  const conflicts = conflictsFor(selections, slots, incoming)
  const populated = BUILDER_CATEGORIES.filter((slot) => selections[slot] !== null).length
  const baselineMismatch =
    proposal.baselineSignature.length > 0 &&
    proposal.baselineSignature !== selectionSignature(selections)
  const draftMismatch = Boolean(
    proposal.draftId && state.draftId && proposal.draftId !== state.draftId,
  )
  return {
    proposalId: proposal.proposalId,
    baselineSignature: proposal.baselineSignature,
    applyMode: proposal.applyMode,
    totalPriceRub: proposal.totalPriceRub,
    slots,
    conflicts,
    replaceAll: populated > 0 && conflicts.length >= populated,
    stale: baselineMismatch || draftMismatch,
    budgetMaxRub: proposal.budgetMaxRub ?? null,
    operation,
    allowedSlots,
    removalAllowed,
    draftId: proposal.draftId ?? state.draftId ?? null,
    baseRevision: state.revision ?? 0,
    unauthorized,
  }
}

export function targetFromChangeSet(changeset: BuildChangeSetModel): ApplyTarget {
  const state = useBuilderStore.getState()
  const selections = state.selections
  const current = currentSlots(selections)
  const slots: Record<Slot, number | null> = { ...current }
  const incoming = new Map<number, ProductCardModel>()
  const operation: AuthorizedOperation = changeset.operation ?? 'review'
  const allowedSlots = changeset.allowedSlots ?? []
  const removalAllowed = changeset.removalAllowed ?? false
  let stale = false
  let unauthorized = false
  let malformed = false

  if (
    changeset.baselineSignature.length > 0 &&
    changeset.baselineSignature !== selectionSignature(selections)
  ) {
    stale = true
  }
  if (changeset.draftId && state.draftId && changeset.draftId !== state.draftId) {
    stale = true
  }

  for (const change of changeset.changes) {
    if (change.newProduct) incoming.set(change.newProduct.productId, change.newProduct)
    // A change set is valid only against the exact draft it was computed from.
    const expectedOld = change.oldProductId ?? null
    if ((current[change.slot] ?? null) !== expectedOld) stale = true
    if (operation === 'general' || operation === 'review') unauthorized = true
    if (
      operation === 'modify_slots' &&
      allowedSlots.length > 0 &&
      !allowedSlots.includes(change.slot)
    ) {
      unauthorized = true
      continue
    }
    if (change.operation === 'remove') {
      if (!removalAllowed) {
        unauthorized = true
        continue
      }
      if (change.newProductId !== null) malformed = true
      slots[change.slot] = null
      continue
    }
    if (change.newProductId === null || change.newProductId <= 0) {
      malformed = true
      continue
    }
    slots[change.slot] = change.newProductId
  }

  if (changeset.changes.length === 0) {
    return {
      proposalId: changeset.proposalId,
      baselineSignature: changeset.baselineSignature,
      applyMode: changeset.applyMode,
      totalPriceRub: changeset.totalAfter,
      slots: current,
      conflicts: [],
      replaceAll: false,
      stale,
      budgetMaxRub: changeset.budgetMaxRub ?? null,
      operation,
      allowedSlots,
      removalAllowed,
      draftId: changeset.draftId ?? state.draftId ?? null,
      baseRevision: state.revision ?? 0,
      unauthorized,
      malformed,
    }
  }

  const conflicts = conflictsFor(selections, slots, incoming)
  const populated = BUILDER_CATEGORIES.filter((slot) => selections[slot] !== null).length
  return {
    proposalId: changeset.proposalId,
    baselineSignature: changeset.baselineSignature,
    applyMode: changeset.applyMode,
    totalPriceRub: changeset.totalAfter,
    slots,
    conflicts,
    replaceAll: populated > 0 && conflicts.length >= populated,
    stale,
    budgetMaxRub: changeset.budgetMaxRub ?? null,
    operation,
    allowedSlots,
    removalAllowed,
    draftId: changeset.draftId ?? state.draftId ?? null,
    baseRevision: state.revision ?? 0,
    unauthorized,
    malformed,
  }
}

export function buildValidationRequest(
  target: ApplyTarget,
  currentSignature: string,
): ProposalValidationRequestModel {
  const request: ProposalValidationRequestModel = {
    items: BUILDER_SLOTS.filter((slot) => target.slots[slot] !== null).map((slot) => ({
      slot,
      product_id: target.slots[slot] as number,
    })),
    baseline_signature: target.baselineSignature,
    current_signature: currentSignature,
    proposal_id: target.proposalId,
    operation: target.operation ?? 'general',
    allowed_slots: target.allowedSlots ?? [],
    removal_allowed: target.removalAllowed ?? false,
  }
  if (target.totalPriceRub !== null) request.expected_total_rub = target.totalPriceRub
  if (target.budgetMaxRub !== null && target.budgetMaxRub !== undefined) {
    request.max_total_rub = target.budgetMaxRub
  }
  const state = useBuilderStore.getState()
  if (state.draftId) request.draft_id = target.draftId ?? state.draftId
  if (typeof state.revision === 'number') request.draft_revision = state.revision
  return request
}

/** Convert a validated backend product reference into the configurator `Product`. */
export function configuratorProduct(
  slot: Slot,
  reference: ProductCardModel,
): Product | null {
  if (reference.productId <= 0 || !Number.isFinite(reference.priceRub) || reference.priceRub < 0) {
    return null
  }
  const category = reference.categoryName ?? CATALOG_CATEGORY_MAP[slot]
  const product: Product = {
    id: reference.productId,
    slug: reference.slug,
    name: reference.name,
    price: reference.priceRub,
    image: reference.imageUrl,
    category,
    type: reference.productTypeName ?? '',
    manufacturer: reference.manufacturerName ?? '',
    rating: 0,
    reviewCount: 0,
    addedAt: '',
    specs: reference.shortSpecs,
    shortSpecs: reference.shortSpecs,
    isActive: reference.isActive,
    categorySlug: reference.categorySlug,
  }
  return restoredProduct(product)
}

export interface ApplyDeps {
  validate: (request: ProposalValidationRequestModel) => Promise<ProposalValidationResponseModel>
  requireConfirmation: boolean
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null
  const status = (error as { status?: unknown }).status
  if (typeof status === 'number' && Number.isFinite(status)) return status
  return null
}

function failureFromError(error: unknown): ApplyOutcome {
  const status = errorStatus(error)
  if (status === 401 || status === 403) {
    return {
      status: 'failed',
      errorKind: 'authorization',
      errorKey: 'ai_chat.apply.errors.unauthorized',
    }
  }
  if (status === null || status === 0) {
    return {
      status: 'failed',
      errorKind: 'network',
      errorKey: 'ai_chat.apply.errors.network',
    }
  }
  return {
    status: 'failed',
    errorKind: 'validation_service',
    errorKey: 'ai_chat.apply.errors.validationService',
  }
}

/**
 * Full deterministic apply pipeline:
 * authoritative draft → exact authorized diff → validation BEFORE confirmation →
 * frozen target → (confirm) → revalidation + draft identity/revision check →
 * atomic store update → bounded pre/post apply snapshot. Saving stays manual.
 */
export async function applyTarget(
  target: ApplyTarget,
  deps: ApplyDeps,
): Promise<ApplyOutcome> {
  const store = useBuilderStore.getState()
  const selections = store.selections
  const signature = selectionSignature(selections)
  const draftId = store.draftId
  const revision = store.revision ?? 0

  if (target.stale) return { status: 'stale' }
  if (target.draftId && draftId && target.draftId !== draftId) return { status: 'stale' }
  if (signature !== target.baselineSignature) return { status: 'stale' }
  if (target.unauthorized) {
    return { status: 'invalid', code: 'unauthorized_operation', reasons: ['unauthorized_operation'] }
  }
  if (target.malformed) {
    return { status: 'invalid', code: 'malformed_proposal', reasons: ['malformed_change'] }
  }
  if (target.slots && Object.values(target.slots).every((value) => value === null)) {
    return {
      status: 'invalid',
      code: 'unauthorized_operation',
      reasons: ['empty_selection'],
    }
  }
  const conflicts = conflictsFor(selections, target.slots).map((conflict) => ({
    ...conflict,
    newProduct:
      target.conflicts.find((candidate) => candidate.slot === conflict.slot)?.newProduct ?? null,
  }))
  // Additions into empty slots are real changes too; conflicts only describe
  // overwriting or removing populated slots that require confirmation.
  if (slotsEqual(currentSlots(selections), target.slots)) return { status: 'unchanged' }

  // 1) Validate the exact frozen target BEFORE any destructive confirmation.
  let response: ProposalValidationResponseModel
  try {
    response = await deps.validate(buildValidationRequest(target, signature))
  } catch (error) {
    return failureFromError(error)
  }

  // 2) Verify draft identity and revision again after the async validation.
  const afterValidation = useBuilderStore.getState()
  if (
    (target.draftId && afterValidation.draftId !== target.draftId) ||
    selectionSignature(afterValidation.selections) !== signature ||
    (afterValidation.revision ?? 0) !== revision
  ) {
    return { status: 'stale' }
  }
  if (response.stale || response.code === 'changed_draft' || response.code === 'stale_proposal') {
    return { status: 'stale' }
  }
  if (response.priceChanged || response.code === 'changed_price') {
    return { status: 'invalid', code: 'changed_price', reasons: response.reasons }
  }
  if (!response.valid) {
    return {
      status: 'invalid',
      code: response.code ?? 'malformed_proposal',
      reasons: response.reasons,
    }
  }
  const expectedSignature = slotsSignature(target.slots)
  if (response.signature && response.signature !== expectedSignature) {
    return { status: 'invalid', code: 'malformed_proposal', reasons: ['signature_mismatch'] }
  }

  // 3) Destructive confirmation uses the exact frozen target and difference.
  if (deps.requireConfirmation && conflicts.length > 0) {
    return {
      status: 'needs_confirmation',
      conflicts,
      replaceAll: target.replaceAll,
      target: { ...target, draftId: target.draftId ?? draftId, baseRevision: revision },
    }
  }

  // 4) Map authoritative validated products into the configurator shape.
  const nextSelections = emptyBuilderSelections()
  const byId = new Map(response.products.map((product) => [product.productId, product]))
  for (const slot of BUILDER_SLOTS) {
    const nextId = target.slots[slot]
    if (nextId === null) continue
    const existing = selections[slot]
    if (existing && existing.id === nextId) {
      nextSelections[slot] = existing
      continue
    }
    const reference = byId.get(nextId)
    if (!reference) {
      return {
        status: 'invalid',
        code: 'unavailable_product',
        reasons: [`unavailable_product:${nextId}`],
      }
    }
    const mapped = configuratorProduct(slot, reference)
    if (!mapped) {
      return {
        status: 'invalid',
        code: 'unavailable_product',
        reasons: [`unavailable_product:${nextId}`],
      }
    }
    nextSelections[slot] = mapped
  }

  // 5) Re-check the draft one last time, then apply atomically and record the
  //    undo snapshot only for this successful change.
  const beforeApply = useBuilderStore.getState()
  if (
    (target.draftId && beforeApply.draftId !== target.draftId) ||
    selectionSignature(beforeApply.selections) !== signature ||
    (beforeApply.revision ?? 0) !== revision
  ) {
    return { status: 'stale' }
  }
  recordAppliedSnapshot(beforeApply.selections, beforeApply.editingBuildId, {
    draftId: beforeApply.draftId,
    revision: beforeApply.revision ?? 0,
    postSelections: nextSelections,
    postRevision: (beforeApply.revision ?? 0) + 1,
    proposalId: target.proposalId,
    operation: target.operation ?? 'general',
  })
  useBuilderStore.getState().applyConfiguration(nextSelections)
  return { status: 'applied', replaced: conflicts }
}
