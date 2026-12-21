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
  changesetAuthorizedTarget,
  proposalAuthorizedTarget,
  type ProposalApplicationView,
} from './proposalState'
import {
  BUILDER_SLOTS,
  type AuthorizedOperation,
  type BuildChangeSetModel,
  type BuildProposalModel,
  type ProductCardModel,
  type Slot,
  type ValidationErrorCode,
} from './types'
import type { ProductCharacteristic } from '../../data/product'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'

/** Server acknowledgement normalized from either wire or model shape. */
export interface ProposalAppliedAck {
  applied?: boolean
  code?: string | null
  priceChanged?: boolean
  totalPriceRub?: number | null
  confirmationToken?: string | null
}

/**
 * Local mutation always succeeds first; the server acknowledgement is reported
 * separately so an unsuccessful confirmation never masquerades as success and
 * never rolls back the already applied local configuration.
 */
export type AppliedAcknowledgement =
  | { status: 'confirmed' }
  | {
      status: 'failed'
      code: string
      priceChanged: boolean
      updatedTotalRub: number | null
      confirmationToken: string | null
      /** Exact report to resend when the customer retries the confirmation. */
      request: ProposalAppliedReport
    }

/** Explicit, structured apply outcomes shown to the user. */
export type ApplyOutcome =
  | { status: 'applied'; replaced: ConflictEntry[]; acknowledgement?: AppliedAcknowledgement }
  | { status: 'unchanged'; alreadyApplied?: boolean }
  | { status: 'stale' }
  | {
      status: 'needs_confirmation'
      conflicts: ConflictEntry[]
      replaceAll: boolean
      /** Fresh authoritative total shown when it differs from the original. */
      updatedTotalRub?: number | null
      /** Validated product names by id (used when the proposal has no card). */
      productNames?: Record<number, string>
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
  editingBuildId?: number | null
  unauthorized?: boolean
  malformed?: boolean
  /** Registered authorized slot set and intended target (for restoration). */
  authorizedSlots?: Slot[]
  intended?: Partial<Record<Slot, number | null>>
  kind?: 'proposal' | 'changeset'
  /** Marks a frozen confirmation whose displayed diff is bound to its revision. */
  frozenConfirmation?: boolean
  /** True for a controlled restoration of a verified applied proposal. */
  restore?: boolean
  /**
   * Total previously shown to the customer (the originally offered total, or the
   * last amount they saw in the price-change dialog). Never overwritten by a
   * fresher validated amount, so the dialog can always display before → after.
   */
  expectedTotalRub?: number | null
  /**
   * Fresh validated total of the current validation round. Kept separate from
   * the originally offered total so a price change never destroys the offer.
   */
  currentTotalRub?: number | null
  /**
   * Amount the customer explicitly confirmed in the confirmation dialog. When
   * the validated total no longer matches it, the confirmation is invalid and
   * the new amount must be approved again.
   */
  confirmedTotalRub?: number | null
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
  const authorized = proposalAuthorizedTarget(proposal)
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
    editingBuildId: state.editingBuildId,
    authorizedSlots: authorized.authorizedSlots,
    intended: authorized.intended,
    kind: 'proposal',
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
  const authorized = changesetAuthorizedTarget(changeset)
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
    editingBuildId: state.editingBuildId,
    authorizedSlots: authorized.authorizedSlots,
    intended: authorized.intended,
    kind: 'changeset',
    unauthorized,
    malformed,
  }
}

/**
 * Controlled restoration target for a verified previously applied proposal:
 * rebases the baseline on the current draft and restores only the originally
 * authorized slots (missing components, and conflicting replacements only when
 * `includeConflicts` is true). Unrelated manual edits are never touched.
 */
export function buildRestoreTarget(
  view: ProposalApplicationView,
  source: {
    proposalId: string
    operation?: AuthorizedOperation
    allowedSlots?: Slot[]
    removalAllowed?: boolean
    applyMode?: BuildProposalModel['applyMode']
    editingBuildId?: number | null
  },
  includeConflicts: boolean,
): ApplyTarget | null {
  const state = useBuilderStore.getState()
  const current = currentSlots(state.selections)
  const slots: Record<Slot, number | null> = { ...current }
  let changed = 0
  for (const slot of view.authorizedSlots) {
    if (!(slot in view.intended)) continue
    const targetId = view.intended[slot] ?? null
    if (targetId === null) continue
    const isMissing = (current[slot] ?? null) === null
    const isConflict = (current[slot] ?? null) !== null && current[slot] !== targetId
    if (isMissing || (isConflict && includeConflicts)) {
      slots[slot] = targetId
      changed += 1
    }
  }
  if (changed === 0) return null
  const conflicts = conflictsFor(state.selections, slots)
  const signature = selectionSignature(state.selections)
  const populated = BUILDER_CATEGORIES.filter((slot) => state.selections[slot] !== null).length
  return {
    proposalId: source.proposalId,
    // Rebased baseline: restoration is validated against the current draft.
    baselineSignature: signature,
    applyMode: source.applyMode ?? 'review_replacements',
    // Null disables the server expected-total rejection; the UI compares the
    // fresh total and asks for confirmation before committing a changed price.
    totalPriceRub: null,
    slots,
    conflicts,
    replaceAll: populated > 0 && conflicts.length >= populated,
    budgetMaxRub: null,
    operation: source.operation ?? 'modify_slots',
    allowedSlots: view.authorizedSlots,
    removalAllowed: false,
    draftId: state.draftId,
    baseRevision: state.revision ?? 0,
    editingBuildId: state.editingBuildId ?? source.editingBuildId ?? null,
    authorizedSlots: view.authorizedSlots,
    intended: view.intended,
    kind: 'proposal',
    restore: true,
    expectedTotalRub: view.record?.intendedTotalRub ?? null,
    currentTotalRub: null,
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
  // The exact amount the customer is looking at: the explicit confirmation when
  // one exists, otherwise the freshest validated total, otherwise the offer.
  if (typeof target.confirmedTotalRub === 'number') {
    request.expected_total_rub = target.confirmedTotalRub
  } else if (typeof target.currentTotalRub === 'number') {
    request.expected_total_rub = target.currentTotalRub
  } else if (target.totalPriceRub !== null) {
    request.expected_total_rub = target.totalPriceRub
  }
  if (target.budgetMaxRub !== null && target.budgetMaxRub !== undefined) {
    request.max_total_rub = target.budgetMaxRub
  }
  const state = useBuilderStore.getState()
  if (state.draftId) request.draft_id = target.draftId ?? state.draftId
  if (typeof state.revision === 'number') request.draft_revision = state.revision
  const editingBuildId = target.editingBuildId ?? state.editingBuildId
  if (typeof editingBuildId === 'number') request.editing_build_id = editingBuildId
  return request
}

/** Convert validated structured characteristics into configurator rows. */
function configuratorCharacteristics(
  reference: ProductCardModel,
): ProductCharacteristic[] | undefined {
  if (!reference.characteristics || reference.characteristics.length === 0) return undefined
  return reference.characteristics.map((row) => ({
    code: row.code,
    name: row.name,
    dataType: row.dataType,
    editor: row.editor ?? undefined,
    unit: row.unit ?? null,
    value: row.value,
    options: row.options?.map((option) => ({
      optionId: option.optionId ?? 0,
      value: option.value,
      quantity: option.quantity,
    })),
    displayValue: row.displayValue,
    showInShort: row.showInShort,
    showInDetails: row.showInDetails,
  }))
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
  const characteristics = configuratorCharacteristics(reference)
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
    characteristics,
    isActive: reference.isActive,
    categorySlug: reference.categorySlug,
  }
  return restoredProduct(product)
}

export interface ProposalAppliedReport {
  proposalId: string
  confirmationToken?: string | null
  draftId?: string | null
  draftRevision?: number | null
  signature?: string | null
}

export interface ApplyDeps {
  validate: (request: ProposalValidationRequestModel) => Promise<ProposalValidationResponseModel>
  /** Reports a completed builder-store mutation to the server-side registry. */
  confirmApplied?: (request: ProposalAppliedReport) => Promise<ProposalAppliedAck | unknown>
  requireConfirmation: boolean
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/**
 * Reads the acknowledgement defensively: accepts the normalized model shape as
 * well as the raw snake_case response. Anything without an explicit
 * `applied: true` is treated as an unsuccessful confirmation.
 */
function normalizeAcknowledgement(raw: unknown): ProposalAppliedAck {
  if (typeof raw !== 'object' || raw === null) return {}
  const record = raw as Record<string, unknown>
  const code = stringOrNull(record.code)
  return {
    applied: record.applied === true,
    code,
    priceChanged:
      record.priceChanged === true || record.price_changed === true || code === 'changed_price',
    totalPriceRub: numberOrNull(record.totalPriceRub ?? record.total_price_rub),
    confirmationToken: stringOrNull(
      record.confirmationToken ?? record.confirmation_token,
    ),
  }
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

  if (target.draftId && draftId && target.draftId !== draftId) return { status: 'stale' }
  // A frozen confirmation is valid only for the exact revision it was shown for:
  // even when the customer changes a component and restores the same product id,
  // the revision changed and the old confirmation becomes invalid.
  if (
    target.frozenConfirmation === true &&
    typeof target.baseRevision === 'number' &&
    target.baseRevision !== revision
  ) {
    return { status: 'stale' }
  }
  // When the relevant target already matches the current draft, the proposal is
  // already applied: no validation call, no duplicate undo snapshot and no
  // stale error — even though the draft signature no longer equals the original
  // baseline.
  if (
    !target.unauthorized &&
    !target.malformed &&
    slotsEqual(currentSlots(selections), target.slots)
  ) {
    // A draft that already matches the authorized target is treated as
    // successfully applied (no duplicate mutation, no second undo snapshot).
    const hasPopulatedSlots = Object.values(target.slots).some((value) => value !== null)
    return { status: 'unchanged', alreadyApplied: hasPopulatedSlots }
  }
  if (target.stale) return { status: 'stale' }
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
  const conflicts = conflictsFor(selections, target.slots, conflictIncoming(target)).map((conflict) => ({
    ...conflict,
    newProduct:
      target.conflicts.find((candidate) => candidate.slot === conflict.slot)?.newProduct ??
      conflict.newProduct ??
      null,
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
  const validatedNames: Record<number, string> = {}
  for (const product of [...response.productDetails, ...response.products]) {
    validatedNames[product.productId] = product.name
  }
  // Price/availability confirmation binding: a confirmation dialog shown to the
  // customer is bound to the exact validated amount. If the catalogue moved on
  // after that amount was displayed (or the amount is no longer valid), the old
  // confirmation is invalidated and the new values must be approved again.
  const confirmedAmount =
    typeof target.confirmedTotalRub === 'number' ? target.confirmedTotalRub : null
  const priceChangedResponse =
    response.priceChanged || response.code === 'changed_price'
  // The amount the customer last saw: their explicit confirmation, or the amount
  // previously displayed (the offer). The fresh validated total never overwrites
  // it, so a price change always shows previous → current.
  const previousTotal =
    confirmedAmount ?? target.expectedTotalRub ?? target.totalPriceRub ?? null
  if (
    priceChangedResponse ||
    (confirmedAmount !== null && response.totalPriceRub !== confirmedAmount)
  ) {
    // A changed price is never applied silently and never reported as a plain
    // invalid target: the customer sees both totals and must confirm the fresh
    // amount explicitly. Any earlier confirmation is invalidated here.
    return {
      status: 'needs_confirmation',
      conflicts,
      replaceAll: target.replaceAll,
      updatedTotalRub: response.totalPriceRub,
      productNames: validatedNames,
      target: {
        ...target,
        // `totalPriceRub` stays the originally offered total.
        currentTotalRub: response.totalPriceRub,
        expectedTotalRub: previousTotal,
        confirmedTotalRub: null,
        draftId: target.draftId ?? draftId,
        baseRevision: revision,
        frozenConfirmation: false,
      },
    }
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
  //    A controlled restoration whose refreshed price differs from the
  //    original requires confirmation as well and shows the updated pricing.
  const priceDiffers =
    target.restore === true &&
    (target.expectedTotalRub ?? target.totalPriceRub) !== null &&
    response.totalPriceRub !== (target.expectedTotalRub ?? target.totalPriceRub)
  if (deps.requireConfirmation && (conflicts.length > 0 || priceDiffers)) {
    return {
      status: 'needs_confirmation',
      conflicts,
      replaceAll: target.replaceAll,
      updatedTotalRub: priceDiffers ? response.totalPriceRub : null,
      productNames: validatedNames,
      target: {
        ...target,
        draftId: target.draftId ?? draftId,
        baseRevision: revision,
        currentTotalRub: response.totalPriceRub,
        // The dialog always compares the amount previously shown with the fresh one.
        expectedTotalRub: priceDiffers
          ? (target.expectedTotalRub ?? target.totalPriceRub)
          : target.expectedTotalRub,
        // The confirmation is bound to the exact amount shown right now.
        confirmedTotalRub: response.totalPriceRub,
        frozenConfirmation: true,
      },
    }
  }

  // 4) Map authoritative validated products into the configurator shape. Complete
  //    validated records (structured characteristics) are preferred over the
  //    compact card list so AI-applied products match manual/saved products.
  const authoritative = response.productDetails.length
    ? response.productDetails
    : response.products
  const nextSelections = emptyBuilderSelections()
  const byId = new Map(authoritative.map((product) => [product.productId, product]))
  for (const slot of BUILDER_SLOTS) {
    const nextId = target.slots[slot]
    if (nextId === null) continue
    const existing = selections[slot]
    // Always refresh from the authoritative validated record — even when the
    // same product id is already in the draft — so stale or incomplete
    // specifications/prices are replaced while unrelated slots stay untouched.
    const reference = byId.get(nextId)
    if (!reference) {
      if (existing && existing.id === nextId) {
        // Unchanged slot whose validated payload carried no product record:
        // keep the current selection instead of dropping a valid product.
        nextSelections[slot] = existing
        continue
      }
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
    authorizedSlots: target.authorizedSlots,
    intendedSlots: target.intended,
    intendedTotalRub: target.expectedTotalRub ?? target.totalPriceRub,
  })
  useBuilderStore.getState().applyConfiguration(nextSelections)
  // The builder store is the application source of truth: the server-side
  // proposal registry is notified only after the actual mutation succeeded.
  // The acknowledgement is inspected and returned — never silently swallowed —
  // while a failed confirmation never rolls back the applied local change.
  let acknowledgement: AppliedAcknowledgement = { status: 'confirmed' }
  if (deps.confirmApplied) {
    const report: ProposalAppliedReport = {
      proposalId: target.proposalId,
      confirmationToken: response.confirmationToken ?? null,
      draftId: useBuilderStore.getState().draftId,
      draftRevision: useBuilderStore.getState().revision ?? null,
      signature: slotsSignature(currentSlots(nextSelections)),
    }
    try {
      const raw = await deps.confirmApplied(report)
      const ack = normalizeAcknowledgement(raw)
      if (ack.applied === true) {
        acknowledgement = { status: 'confirmed' }
      } else {
        acknowledgement = {
          status: 'failed',
          code: ack.code ?? 'not_applied',
          priceChanged: ack.priceChanged === true,
          updatedTotalRub: numberOrNull(ack.totalPriceRub),
          confirmationToken: ack.confirmationToken ?? null,
          request: report,
        }
      }
    } catch (error) {
      const status = errorStatus(error)
      acknowledgement = {
        status: 'failed',
        code:
          status === 401 || status === 403
            ? 'unauthorized'
            : status === null || status === 0
              ? 'network'
              : 'server_error',
        priceChanged: false,
        updatedTotalRub: null,
        confirmationToken: null,
        request: report,
      }
    }
  }
  return { status: 'applied', replaced: conflicts, acknowledgement }
}

function conflictIncoming(target: ApplyTarget): Map<number, ProductCardModel> {
  const incoming = new Map<number, ProductCardModel>()
  for (const conflict of target.conflicts) {
    if (conflict.newProduct) incoming.set(conflict.newProduct.productId, conflict.newProduct)
  }
  return incoming
}
