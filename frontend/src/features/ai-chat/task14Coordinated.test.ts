import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CATALOG_CATEGORY_MAP,
  emptyBuilderSelections,
  estimateComponentPower,
  selectionSignature,
  useBuilderStore,
} from '../../stores/builderStore'
import { useAccountStore } from '../../stores/accountStore'
import { deriveBuilderSpecs } from '../../data/builderSpecs'
import { characteristicNumber } from '../../data/product'
import {
  applyTarget,
  buildRestoreTarget,
  configuratorProduct,
  slotsSignature,
  targetFromChangeSet,
  targetFromProposal,
} from './applyProposal'
import {
  changesetAuthorizedTarget,
  deriveProposalState,
  proposalAuthorizedTarget,
} from './proposalState'
import {
  advanceReveal,
  splitGraphemes,
  splitRevealBlocks,
} from './streamingText'
import { SmoothScrollFollower } from './scrollFollower'
import { clearUndoSnapshots, undoSnapshotCount } from './undoProposal'
import type {
  BuildChangeSetModel,
  BuildProposalModel,
  ProductCardModel,
  ProductCharacteristicModel,
  Slot,
} from './types'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'
import ruAi from '../../i18n/locales/ru.ai.json'
import enAi from '../../i18n/locales/en.ai.json'

function characteristic(
  code: string,
  name: string,
  value: unknown,
  displayValue: string,
): ProductCharacteristicModel {
  return {
    code,
    name,
    dataType: typeof value === 'number' ? 'number' : 'string',
    editor: null,
    unit: null,
    value,
    options: [],
    displayValue,
    showInShort: true,
    showInDetails: true,
  }
}

const ALL_SLOTS: Slot[] = [
  'cpu',
  'mobo',
  'gpu',
  'ram',
  'storage',
  'psu',
  'case',
  'cooling',
]

interface CardSpec {
  id: number
  slot: Slot
  name: string
  price: number
  characteristics?: ProductCharacteristicModel[]
}

function card(spec: CardSpec): ProductCardModel {
  return {
    productId: spec.id,
    slug: `p-${spec.id}`,
    name: spec.name,
    categorySlug: spec.slot,
    categoryName: CATALOG_CATEGORY_MAP[spec.slot],
    productTypeName: spec.slot,
    manufacturerName: 'Brand',
    imageUrl: `/media/${spec.id}.jpg`,
    priceRub: spec.price,
    shortSpecs: [],
    isActive: true,
    availability: 'in_stock',
    stockQuantity: 5,
    productUrl: `/products/p-${spec.id}`,
    characteristics: spec.characteristics ?? [],
  }
}

const CPU = card({
  id: 1,
  slot: 'cpu',
  name: 'CPU 1',
  price: 32940,
  characteristics: [
    characteristic('socket', 'Сокет', 'AM5', 'AM5'),
    characteristic('thermal_design_power_w', 'Теплопакет', 125, '125 Вт'),
  ],
})
const MOBO = card({ id: 2, slot: 'mobo', name: 'Board 2', price: 15000 })
const GPU = card({
  id: 3,
  slot: 'gpu',
  name: 'GPU 3',
  price: 40000,
  characteristics: [
    characteristic('max_power_draw_w', 'Потребление', 320, '320 Вт'),
    characteristic('gpu_model', 'Графический процессор', 'Test GPU', 'Test GPU'),
  ],
})
const RAM = card({ id: 4, slot: 'ram', name: 'RAM 4', price: 8000 })
const STORAGE = card({ id: 5, slot: 'storage', name: 'SSD 5', price: 12000 })
const STORAGE_NEW = card({
  id: 6,
  slot: 'storage',
  name: 'SSD 6',
  price: 16990,
  characteristics: [characteristic('capacity_gb', 'Объём', 2048, '2 ТБ')],
})
const PSU = card({ id: 7, slot: 'psu', name: 'PSU 7', price: 12000 })
const CASE = card({ id: 8, slot: 'case', name: 'Case 8', price: 5000 })
const COOLING = card({ id: 9, slot: 'cooling', name: 'Cooler 9', price: 4000 })
const FULL_BUILD = [CPU, MOBO, GPU, RAM, STORAGE, PSU, CASE, COOLING]
const TOTAL = FULL_BUILD.reduce((sum, item) => sum + item.priceRub, 0)

function fullProposal(products = FULL_BUILD, proposalId = 'prp_full'): BuildProposalModel {
  const selections = emptyBuilderSelections()
  return {
    proposalId,
    title: 'Предложенная конфигурация',
    reason: 'Подбор',
    items: products.map((item) => ({
      slot: item.categorySlug as Slot,
      productId: item.productId,
      product: item,
    })),
    missingSlots: [],
    totalPriceRub: products.reduce((sum, item) => sum + item.priceRub, 0),
    compatibility: null,
    baselineSignature: selectionSignature(selections),
    applyMode: 'fill_empty',
    editingBuildId: null,
    budgetMaxRub: null,
    operation: 'new_build',
    allowedSlots: ALL_SLOTS,
    removalAllowed: false,
    draftId: null,
    draftRevision: null,
  }
}

function validationResponse(
  targetSlots: Record<Slot, number | null>,
  products: ProductCardModel[],
  overrides: Partial<ProposalValidationResponseModel> = {},
): ProposalValidationResponseModel {
  return {
    valid: true,
    code: 'ok',
    stage: 'ok',
    affectedSlots: [],
    reasons: [],
    slots: targetSlots,
    signature: slotsSignature(targetSlots),
    totalPriceRub: products.reduce((sum, item) => sum + item.priceRub, 0),
    compatibility: {
      overallStatus: 'unknown',
      items: [],
      checkedProductIds: products.map((item) => item.productId),
      source: 'backend',
      checked: true,
      complete: false,
      missingSlots: [],
    },
    products,
    productDetails: products,
    stale: false,
    priceChanged: false,
    ...overrides,
  }
}

function currentIds(): Partial<Record<Slot, number | null>> {
  const selections = useBuilderStore.getState().selections
  const result: Partial<Record<Slot, number | null>> = {}
  for (const slot of ALL_SLOTS) result[slot] = selections[slot]?.id ?? null
  return result
}

beforeEach(() => {
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Task 01/02: reactive proposal state and controlled restoration', () => {
  it('keeps the original proposal and derives applied/missing/conflict state reactively', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const products = request.items
        .map((item) => FULL_BUILD.find((candidate) => candidate.productId === item.product_id))
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products)
    })
    const target = targetFromProposal(proposal)
    const first = await applyTarget(target, { validate, requireConfirmation: true })
    expect(first.status).toBe('applied')
    expect(validate).toHaveBeenCalledTimes(1)
    expect(undoSnapshotCount()).toBe(1)

    const authorized = proposalAuthorizedTarget(proposal)
    const state = useBuilderStore.getState()
    const applied = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: state.draftId,
      currentIds: currentIds(),
    })
    expect(applied.status).toBe('applied')
    expect(applied.restorableSlots).toEqual([])

    // Repeating the exact original proposal: already matching, no redundant
    // validation, no duplicate undo snapshot, no stale error.
    const repeat = await applyTarget(targetFromProposal(proposal), {
      validate,
      requireConfirmation: true,
    })
    expect(repeat.status).toBe('unchanged')
    expect(validate).toHaveBeenCalledTimes(1)
    expect(undoSnapshotCount()).toBe(1)

    // Remove one component manually: the original proposal is still useful.
    useBuilderStore.getState().removeProduct('storage')
    const afterRemoval = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(afterRemoval.status).toBe('applied_missing')
    expect(afterRemoval.missingSlots).toEqual(['storage'])
    expect(afterRemoval.restorableSlots).toEqual(['storage'])
    expect(afterRemoval.restorationNeedsConfirmation).toBe(false)
    expect(ruAi.ai_chat.apply.restoreOne).toBe('Восстановить компонент')
    expect(enAi.ai_chat.apply.restoreOne).toBe('Restore component')

    // Restore without any new AI answer.
    const restoreTarget = buildRestoreTarget(
      afterRemoval,
      { proposalId: proposal.proposalId, operation: 'new_build', allowedSlots: ALL_SLOTS },
      true,
    )
    expect(restoreTarget).not.toBeNull()
    expect(restoreTarget?.slots.storage).toBe(STORAGE.productId)
    expect(restoreTarget?.restore).toBe(true)
    const restored = await applyTarget(restoreTarget!, {
      validate,
      requireConfirmation: true,
    })
    expect(restored.status).toBe('applied')
    expect(useBuilderStore.getState().selections.storage?.id).toBe(STORAGE.productId)
    const restoredView = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(restoredView.status).toBe('applied')

    // Multiple missing components use the plural restoration wording.
    useBuilderStore.getState().removeProduct('storage')
    useBuilderStore.getState().removeProduct('gpu')
    const multiple = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(multiple.status).toBe('applied_missing')
    expect(multiple.missingSlots.sort()).toEqual(['gpu', 'storage'])
    expect(ruAi.ai_chat.apply.restoreMany).toBe('Восстановить компоненты')
    expect(enAi.ai_chat.apply.restoreMany).toBe('Restore components')
  })

  it('requires confirmation for conflicting manual replacements and never loses manual edits', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const products = request.items
        .map((item) =>
          [...FULL_BUILD, STORAGE_NEW].find((candidate) => candidate.productId === item.product_id),
        )
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products)
    })
    await applyTarget(targetFromProposal(proposal), { validate, requireConfirmation: true })
    const authorized = proposalAuthorizedTarget(proposal)
    // Manual conflicting replacement in the storage slot.
    const manualStorage = configuratorProduct('storage', STORAGE_NEW)!
    useBuilderStore.getState().setProduct('storage', manualStorage)
    const view = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(view.status).toBe('applied_conflicts')
    expect(view.conflictSlots).toEqual(['storage'])
    expect(view.restorationNeedsConfirmation).toBe(true)
    // Without confirmation conflicts are not overwritten.
    expect(
      buildRestoreTarget(
        view,
        { proposalId: proposal.proposalId, operation: 'new_build', allowedSlots: ALL_SLOTS },
        false,
      ),
    ).toBeNull()
    const frozen = buildRestoreTarget(
      view,
      { proposalId: proposal.proposalId, operation: 'new_build', allowedSlots: ALL_SLOTS },
      true,
    )!
    const first = await applyTarget(frozen, { validate, requireConfirmation: true })
    expect(first.status).toBe('needs_confirmation')
    if (first.status === 'needs_confirmation') {
      expect(first.conflicts[0]?.slot).toBe('storage')
      expect(useBuilderStore.getState().selections.storage?.id).toBe(STORAGE_NEW.productId)
      const confirmed = await applyTarget(first.target, {
        validate,
        requireConfirmation: false,
      })
      expect(confirmed.status).toBe('applied')
      expect(useBuilderStore.getState().selections.storage?.id).toBe(STORAGE.productId)
    }
  })

  it('restores only originally authorized slots of a partial change set', async () => {
    useBuilderStore.getState().applyConfiguration(
      Object.fromEntries([
        ['cpu', configuratorProduct('cpu', CPU)],
        ['mobo', configuratorProduct('mobo', MOBO)],
        ['gpu', configuratorProduct('gpu', GPU)],
        ['ram', configuratorProduct('ram', RAM)],
        ['storage', configuratorProduct('storage', STORAGE)],
        ['psu', configuratorProduct('psu', PSU)],
        ['case', configuratorProduct('case', CASE)],
        ['cooling', configuratorProduct('cooling', COOLING)],
      ]) as never,
    )
    const changeset: BuildChangeSetModel = {
      proposalId: 'prp_change',
      title: 'Изменение',
      reason: '',
      baselineSignature: selectionSignature(useBuilderStore.getState().selections),
      changes: [
        {
          slot: 'storage',
          operation: 'replace',
          oldProductId: STORAGE.productId,
          newProductId: STORAGE_NEW.productId,
          oldProduct: STORAGE,
          newProduct: STORAGE_NEW,
          reason: '',
        },
      ],
      totalBefore: TOTAL,
      totalAfter: TOTAL - STORAGE.priceRub + STORAGE_NEW.priceRub,
      compatibility: null,
      reversalOf: null,
      applyMode: 'review_replacements',
      outcome: 'changes',
      operation: 'modify_slots',
      allowedSlots: ['storage'],
      removalAllowed: false,
      draftId: null,
      draftRevision: null,
    }
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const pool = [...FULL_BUILD, STORAGE_NEW]
      const products = request.items
        .map((item) => pool.find((candidate) => candidate.productId === item.product_id))
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products)
    })
    // The user explicitly confirmed replacing the storage slot.
    const applied = await applyTarget(targetFromChangeSet(changeset), {
      validate,
      requireConfirmation: false,
    })
    expect(applied.status).toBe('applied')
    // Manual edit outside the authorized slots and removal of the changed slot.
    const manualRam = configuratorProduct('ram', card({ id: 99, slot: 'ram', name: 'Manual RAM', price: 9000 }))!
    useBuilderStore.getState().setProduct('ram', manualRam)
    useBuilderStore.getState().removeProduct('storage')
    const authorized = changesetAuthorizedTarget(changeset)
    expect(authorized.authorizedSlots).toEqual(['storage'])
    const view = deriveProposalState({
      proposalId: changeset.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(view.status).toBe('applied_missing')
    expect(view.missingSlots).toEqual(['storage'])
    const restore = buildRestoreTarget(
      view,
      { proposalId: changeset.proposalId, operation: 'modify_slots', allowedSlots: ['storage'] },
      true,
    )!
    expect(restore.slots.storage).toBe(STORAGE_NEW.productId)
    expect(restore.slots.ram).toBe(99)
    expect(restore.authorizedSlots).toEqual(['storage'])
  })

  it('rejects different drafts, expires, and invalidates confirmations after revision changes', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const products = request.items
        .map((item) => FULL_BUILD.find((candidate) => candidate.productId === item.product_id))
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products)
    })
    await applyTarget(targetFromProposal(proposal), { validate, requireConfirmation: true })
    const authorized = proposalAuthorizedTarget(proposal)

    // Different draft with identical components -> foreign, rejected safely.
    const foreign = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: 'another-draft',
      currentIds: currentIds(),
    })
    expect(foreign.status).toBe('foreign')

    // Expired proposal.
    const expired = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
      expired: true,
    })
    expect(expired.status).toBe('expired')
    expect(ruAi.ai_chat.apply.alreadyAppliedConfiguration).toBe(
      'Конфигурация уже применена в конструкторе.',
    )
    expect(enAi.ai_chat.apply.alreadyAppliedConfiguration).toBe(
      'This configuration is already applied in the configurator.',
    )

    // Conflicting replacement -> validated confirmation frozen for the current
    // revision; changing a component and restoring its original id changes the
    // revision and invalidates the old confirmation even with identical ids.
    useBuilderStore.getState().setProduct(
      'storage',
      configuratorProduct('storage', STORAGE_NEW)!,
    )
    const view = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    expect(view.status).toBe('applied_conflicts')
    const restore = buildRestoreTarget(
      view,
      { proposalId: proposal.proposalId, operation: 'new_build', allowedSlots: ALL_SLOTS },
      true,
    )!
    const pending = await applyTarget(restore, { validate, requireConfirmation: true })
    expect(pending.status).toBe('needs_confirmation')
    if (pending.status !== 'needs_confirmation') throw new Error('expected confirmation')
    expect(pending.target.frozenConfirmation).toBe(true)
    // Customer removes and re-adds the same conflicting component: identical
    // selections, different revision.
    useBuilderStore.getState().removeProduct('storage')
    useBuilderStore.getState().setProduct(
      'storage',
      configuratorProduct('storage', STORAGE_NEW)!,
    )
    const stale = await applyTarget(pending.target, {
      validate,
      requireConfirmation: false,
    })
    expect(stale.status).toBe('stale')
  })

  it('asks for confirmation with updated pricing when restoration price changed and reports unavailable products', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const products = request.items
        .map((item) => FULL_BUILD.find((candidate) => candidate.productId === item.product_id))
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products, {
        totalPriceRub:
          products.reduce((sum, item) => sum + item.priceRub, 0) + 500,
      })
    })
    await applyTarget(targetFromProposal(proposal), { validate, requireConfirmation: true })
    const authorized = proposalAuthorizedTarget(proposal)
    useBuilderStore.getState().removeProduct('storage')
    const view = deriveProposalState({
      proposalId: proposal.proposalId,
      authorizedSlots: authorized.authorizedSlots,
      intended: authorized.intended,
      draftId: useBuilderStore.getState().draftId,
      currentIds: currentIds(),
    })
    const restore = buildRestoreTarget(
      view,
      { proposalId: proposal.proposalId, operation: 'new_build', allowedSlots: ALL_SLOTS },
      true,
    )!
    const outcome = await applyTarget(restore, { validate, requireConfirmation: true })
    expect(outcome.status).toBe('needs_confirmation')
    if (outcome.status === 'needs_confirmation') {
      expect(outcome.updatedTotalRub).toBe(TOTAL + 500)
    }

    const unavailableValidate = vi.fn(async () =>
      validationResponse({} as Record<Slot, number | null>, [], {
        valid: false,
        code: 'unavailable_product',
        stage: 'catalog',
        reasons: ['unavailable_product:5'],
      }),
    )
    useBuilderStore.getState().clearAll()
    const target = targetFromProposal(proposal)
    const unavailable = await applyTarget(target, {
      validate: unavailableValidate,
      requireConfirmation: true,
    })
    expect(unavailable.status).toBe('invalid')
    if (unavailable.status === 'invalid') {
      expect(unavailable.code).toBe('unavailable_product')
      expect(unavailable.reasons).toContain('unavailable_product:5')
    }
    expect(ruAi.ai_chat.apply.unavailableNamed).toContain('{{name}}')
    expect(ruAi.ai_chat.apply.codes.proposal_expired).toBeTruthy()
  })
})

describe('Task 03/04: complete product data and power estimation', () => {
  it('maps structured characteristics into the configurator product and updates specs/power', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async (request: ProposalValidationRequestModel) => {
      const products = request.items
        .map((item) => FULL_BUILD.find((candidate) => candidate.productId === item.product_id))
        .filter((item): item is ProductCardModel => Boolean(item))
      const slots = Object.fromEntries(
        request.items.map((item) => [item.slot, item.product_id]),
      ) as Record<Slot, number | null>
      for (const slot of ALL_SLOTS) if (!(slot in slots)) slots[slot] = null
      return validationResponse(slots, products)
    })
    const outcome = await applyTarget(targetFromProposal(proposal), {
      validate,
      requireConfirmation: true,
    })
    expect(outcome.status).toBe('applied')
    const selections = useBuilderStore.getState().selections
    expect(characteristicNumber(selections.cpu, 'thermal_design_power_w')).toBe(125)
    expect(characteristicNumber(selections.gpu, 'max_power_draw_w')).toBe(320)
    expect(estimateComponentPower(selections)).toBe(445)
    const specs = deriveBuilderSpecs(selections)
    expect(specs.some((row) => row.label === 'Сокет процессора' && row.value === 'AM5')).toBe(true)
    expect(specs.some((row) => row.value.includes('445'))).toBe(true)

    // Missing technical evidence stays honestly unavailable (never inferred from name).
    const noPower = configuratorProduct(
      'gpu',
      card({ id: 50, slot: 'gpu', name: 'RTX 9999 500W', price: 100000 }),
    )!
    const missing = emptyBuilderSelections()
    missing.gpu = noPower
    missing.cpu = configuratorProduct('cpu', card({ id: 51, slot: 'cpu', name: 'CPU 200W', price: 30000 }))!
    expect(estimateComponentPower(missing)).toBeNull()
    expect(deriveBuilderSpecs(missing).some((row) => row.value.includes('Потребление'))).toBe(false)
  })
})

describe('Task 06: grapheme-safe reveal fragments and stable blocks', () => {
  it('keeps grapheme clusters intact and paces completion with a bounded catch-up', () => {
    expect(splitGraphemes('👨‍👩‍👧‍👦')).toHaveLength(1)
    expect(splitGraphemes('é')).toHaveLength(1)
    const emoji = splitGraphemes('OK 👍🏽!')
    expect(emoji.join('')).toBe('OK 👍🏽!')
    // A 2000-character response arriving at once is revealed progressively, not
    // in an abrupt ~180 ms flush.
    let shown = 0
    let frames = 0
    let elapsed = 0
    while (shown < 2000 && frames < 1000) {
      shown = advanceReveal(shown, 2000, 1 / 60, false)
      frames += 1
      elapsed += 1000 / 60
    }
    expect(shown).toBe(2000)
    // 183 ms was ~11 frames; a natural bounded reveal takes clearly longer but
    // stays responsive (well under four seconds).
    expect(frames).toBeGreaterThan(30)
    expect(elapsed).toBeLessThan(4000)
    // While the provider is streaming the rate is bounded too.
    expect(advanceReveal(0, 5000, 5, true)).toBeLessThan(200)
  })

  it('keeps completed block identities stable while the active block grows', () => {
    const first = splitRevealBlocks('Первый абзац.\n\nВторой', true)
    const second = splitRevealBlocks('Первый абзац.\n\nВторой абзац растёт', true)
    expect(first.map((block) => block.key)).toEqual(['block-0', 'block-1'])
    expect(second.map((block) => block.key)).toEqual(['block-0', 'block-1'])
    expect(second[0]?.text).toBe(first[0]?.text)
    expect(second[0]?.active).toBe(false)
    expect(second[1]?.active).toBe(true)
  })
})

/* ── Task 15: manual scroll resistance near the bottom ───────────────────── */

describe('Task 15: manual scroll priority and no backwards overwrite', () => {
  let frames: Map<number, FrameRequestCallback>
  let nextFrameId: number
  let now: number

  function installFrames() {
    frames = new Map()
    nextFrameId = 1
    now = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id)
    })
  }

  function runFrame(advanceMs = 16) {
    now += advanceMs
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, callback] of pending) callback(now)
  }

  function makeScroller(contentHeight = 1200, clientHeight = 200) {
    const element = document.createElement('div')
    const state = { top: 0, contentHeight, clientHeight }
    Object.defineProperty(element, 'scrollHeight', {
      configurable: true,
      get: () => state.contentHeight,
    })
    Object.defineProperty(element, 'clientHeight', {
      configurable: true,
      get: () => state.clientHeight,
    })
    Object.defineProperty(element, 'scrollTop', {
      configurable: true,
      get: () => state.top,
      set: (value: number) => {
        state.top = value
      },
    })
    return { element, state }
  }

  it('never overwrites newer manual downward movement with an older interpolation', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1200, 200)
    follower.attach(element)
    follower.follow()
    // Opening snap to the bottom (1000), then new content grows the scroller.
    state.contentHeight = 1400
    follower.noteContentChanged()
    runFrame()
    expect(frames.size).toBe(1)
    const beforeManual = state.top
    expect(beforeManual).toBeLessThan(1200)

    // Manual wheel step lands at 985 (inside the final 64 px threshold).
    state.top = 985
    follower.handleScroll()
    expect(frames.size).toBe(0)
    // Any obsolete animation was cancelled: no frame moves the viewport back.
    follower.noteContentChanged()
    // Content did not change size, so no new animation is scheduled.
    expect(frames.size).toBe(0)
    expect(state.top).toBe(985)

    // A rapid second manual step to 1000 stays exactly at 1000.
    state.top = 1000
    follower.handleScroll()
    expect(state.top).toBe(1000)
    runFrame()
    expect(state.top).toBe(1000)
    expect(follower.isPinned).toBe(false)

    // Fractional positions are respected as well.
    state.top = 998.5
    follower.handleScroll()
    expect(state.top).toBe(998.5)
    expect(follower.isPinned).toBe(false)

    // Intentional return to the very bottom resumes following new content.
    state.top = 1200
    follower.handleScroll()
    expect(follower.isPinned).toBe(true)
    state.contentHeight = 1500
    follower.noteContentChanged()
    expect(frames.size).toBe(1)
    let guard = 0
    while (frames.size > 0 && guard < 400) {
      const before = state.top
      runFrame()
      expect(state.top).toBeGreaterThanOrEqual(before)
      guard += 1
    }
    expect(state.top).toBe(1300)
  })

  it('keeps following after a clamped initial write (content still fits)', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(400, 472)
    Object.defineProperty(element, 'scrollTop', {
      configurable: true,
      get: () => state.top,
      set: (value: number) => {
        // Real browsers clamp scrollTop to the scrollable range.
        const max = Math.max(0, state.contentHeight - state.clientHeight)
        state.top = Math.max(0, Math.min(max, value))
      },
    })
    follower.attach(element)
    follower.pinTurnStart(element)
    expect(state.top).toBe(0)
    // New response text grows the container: following must start, not stop
    // because the clamped write looked different from the written value.
    state.contentHeight = 1600
    follower.noteContentChanged()
    expect(frames.size).toBe(1)
    let guard = 0
    while (frames.size > 0 && guard < 500) {
      const before = state.top
      runFrame()
      expect(state.top).toBeGreaterThanOrEqual(before)
      guard += 1
    }
    expect(state.top).toBe(1128)
  })

  it('suspends immediately on an upward scroll and respects reduced motion', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1400, 200)
    follower.attach(element)
    follower.follow()
    expect(state.top).toBe(1200)

    state.top = 1000
    follower.handleScroll()
    expect(follower.isPinned).toBe(false)
    state.contentHeight = 2200
    follower.noteContentChanged()
    expect(frames.size).toBe(0)
    expect(state.top).toBe(1000)

    follower.setReducedMotion(true)
    follower.pinToBottom()
    expect(state.top).toBe(2000)
    state.contentHeight = 2600
    follower.noteContentChanged()
    expect(state.top).toBe(2400)
    expect(frames.size).toBe(0)
  })
})
