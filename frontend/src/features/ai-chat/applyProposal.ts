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
import { BUILDER_SLOTS, type BuildChangeSetModel, type BuildProposalModel, type ProductCardModel, type Slot } from './types'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'

/** Explicit, conflicted or stale apply outcomes shown to the user. */
export type ApplyOutcome =
  | { status: 'applied'; replaced: ConflictEntry[] }
  | { status: 'unchanged' }
  | { status: 'stale' }
  | { status: 'needs_confirmation'; conflicts: ConflictEntry[]; replaceAll: boolean }
  | { status: 'invalid'; reasons: string[] }
  | { status: 'failed'; errorKey: string }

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

/**
 * True when applying the target would actually change the current draft.
 * A proposal that only repeats the already selected slots has nothing to apply
 * and must not trigger navigation or be reported as applied.
 */
export function targetHasChanges(target: ApplyTarget): boolean {
  if (target.stale) return false
  const selections = useBuilderStore.getState().selections
  for (const slot of BUILDER_SLOTS) {
    if ((selections[slot]?.id ?? null) !== target.slots[slot]) return true
  }
  return false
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

export function targetFromProposal(proposal: BuildProposalModel): ApplyTarget {
  const slots = {} as Record<Slot, number | null>
  for (const slot of BUILDER_SLOTS) slots[slot] = null
  const incoming = new Map<number, ProductCardModel>()
  for (const item of proposal.items) {
    // The explicit product id is authoritative even when presentation metadata
    // is unavailable; a null product with a non-null id is NOT a removal.
    const nextId = item.productId ?? item.product?.productId ?? null
    slots[item.slot] = nextId
    if (item.product) incoming.set(item.product.productId, item.product)
  }
  const selections = useBuilderStore.getState().selections
  const conflicts = conflictsFor(selections, slots, incoming)
  const populated = BUILDER_CATEGORIES.filter((slot) => selections[slot] !== null).length
  return {
    proposalId: proposal.proposalId,
    baselineSignature: proposal.baselineSignature,
    applyMode: proposal.applyMode,
    totalPriceRub: proposal.totalPriceRub,
    slots,
    conflicts,
    replaceAll: populated > 0 && conflicts.length >= populated,
    budgetMaxRub: proposal.budgetMaxRub ?? null,
  }
}

export function targetFromChangeSet(changeset: BuildChangeSetModel): ApplyTarget {
  const selections = useBuilderStore.getState().selections
  const current = currentSlots(selections)
  const slots: Record<Slot, number | null> = { ...current }
  const incoming = new Map<number, ProductCardModel>()
  for (const change of changeset.changes) {
    if (change.newProduct) incoming.set(change.newProduct.productId, change.newProduct)
    // A change set is valid only against the exact draft it was computed from;
    // a mismatching old id is treated as stale even before server validation.
    const expectedOld = change.oldProductId ?? null
    if ((current[change.slot] ?? null) !== expectedOld) {
      // A stale change is never partially applied; force a stale outcome.
      return {
        proposalId: changeset.proposalId,
        baselineSignature: changeset.baselineSignature,
        applyMode: changeset.applyMode,
        totalPriceRub: changeset.totalAfter,
        slots: current,
        conflicts: [],
        replaceAll: false,
        stale: true,
      }
    }
    slots[change.slot] = change.newProductId ?? null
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
    budgetMaxRub: changeset.budgetMaxRub ?? null,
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
  }
  if (target.totalPriceRub !== null) request.expected_total_rub = target.totalPriceRub
  if (target.budgetMaxRub !== null && target.budgetMaxRub !== undefined) {
    request.max_total_rub = target.budgetMaxRub
  }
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

/**
 * Full deterministic apply pipeline:
 * baseline check → conflict confirmation → backend revalidation → atomic store
 * update → bounded pre-apply snapshot. Saving remains a separate user action.
 */
export async function applyTarget(
  target: ApplyTarget,
  deps: ApplyDeps,
): Promise<ApplyOutcome> {
  const store = useBuilderStore.getState()
  const selections = store.selections
  const signature = selectionSignature(selections)
  if (target.stale || signature !== target.baselineSignature) {
    return { status: 'stale' }
  }
  if (!targetHasChanges(target)) {
    return { status: 'unchanged' }
  }
  const conflicts = conflictsFor(selections, target.slots).map((conflict) => ({
    ...conflict,
    newProduct:
      target.conflicts.find((candidate) => candidate.slot === conflict.slot)?.newProduct ?? null,
  }))
  if (deps.requireConfirmation && conflicts.length > 0) {
    return {
      status: 'needs_confirmation',
      conflicts,
      replaceAll: target.replaceAll,
    }
  }
  if (target.replaceAll && target.applyMode === 'replace_all_with_confirmation' && deps.requireConfirmation) {
    return {
      status: 'needs_confirmation',
      conflicts,
      replaceAll: true,
    }
  }

  let response: ProposalValidationResponseModel
  try {
    response = await deps.validate(buildValidationRequest(target, signature))
  } catch {
    return { status: 'failed', errorKey: 'ai_chat.apply.errors.validationUnavailable' }
  }
  if (response.stale) return { status: 'stale' }
  if (!response.valid) {
    return { status: 'invalid', reasons: response.reasons }
  }

  // Attempting to apply also requires the draft to be unchanged since validation.
  if (selectionSignature(useBuilderStore.getState().selections) !== signature) {
    return { status: 'stale' }
  }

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
      return { status: 'failed', errorKey: 'ai_chat.apply.errors.unavailableProduct' }
    }
    const mapped = configuratorProduct(slot, reference)
    if (!mapped) {
      return { status: 'failed', errorKey: 'ai_chat.apply.errors.unavailableProduct' }
    }
    nextSelections[slot] = mapped
  }

  // Capture the exact previous state before the atomic mutation.
  recordAppliedSnapshot(selections, store.editingBuildId)
  useBuilderStore.getState().applyConfiguration(nextSelections)
  return { status: 'applied', replaced: conflicts }
}
