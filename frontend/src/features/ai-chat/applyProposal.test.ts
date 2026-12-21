import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyTarget,
  configuratorProduct,
  slotsSignature,
  targetFromChangeSet,
  targetFromProposal,
} from './applyProposal'
import {
  clearUndoSnapshots,
  latestAppliedSnapshot,
  recordAppliedSnapshot,
  undoSnapshotCount,
} from './undoProposal'
import { useAccountStore } from '../../stores/accountStore'
import {
  emptyBuilderSelections,
  selectionSignature,
  useBuilderStore,
  type BuilderSelections,
} from '../../stores/builderStore'
import type { BuildChangeSetModel, BuildProposalModel, ProductCardModel } from './types'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'

const card = (id: number, slot: 'cpu' | 'gpu' | 'ram', price = 10000): ProductCardModel => ({
  productId: id,
  slug: `p-${id}`,
  name: `Product ${id}`,
  categorySlug: slot,
  categoryName: slot === 'cpu' ? 'Процессоры' : slot === 'gpu' ? 'Видеокарты' : 'Оперативная память',
  productTypeName: slot,
  manufacturerName: 'Brand',
  imageUrl: `/media/${id}.jpg`,
  priceRub: price,
  shortSpecs: ['spec'],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 5,
  productUrl: `/products/p-${id}`,
})

const builderProduct = (id: number, slot: 'cpu' | 'gpu' | 'ram', price = 10000) => ({
  id,
  slug: `p-${id}`,
  name: `Product ${id}`,
  price,
  image: `/media/${id}.jpg`,
  category: slot === 'cpu' ? 'Процессоры' : slot === 'gpu' ? 'Видеокарты' : 'Оперативная память',
  type: slot,
  manufacturer: 'Brand',
  rating: 0,
  reviewCount: 0,
  addedAt: '',
  specs: ['spec'],
  shortSpecs: ['spec'],
})

const emptyProposal = (items: BuildProposalModel['items'], signature: string): BuildProposalModel => ({
  proposalId: 'p-1',
  title: 'Предложенная конфигурация',
  reason: '',
  items,
  missingSlots: [],
  totalPriceRub: 20000,
  compatibility: null,
  baselineSignature: signature,
  applyMode: 'review_replacements',
  editingBuildId: null,
  operation: 'modify_slots',
  allowedSlots: ['cpu', 'gpu', 'ram'],
  removalAllowed: false,
})

const validResponse = (
  products: ProductCardModel[],
  slots: Record<string, number | null>,
): ProposalValidationResponseModel => {
  const completeSlots = {
    cpu: null,
    mobo: null,
    gpu: null,
    ram: null,
    storage: null,
    psu: null,
    case: null,
    cooling: null,
    ...slots,
  } as Record<string, number | null>
  return {
    valid: true,
    code: 'ok',
    stage: 'ok',
    affectedSlots: [],
    reasons: [],
    slots: completeSlots as ProposalValidationResponseModel['slots'],
    signature: slotsSignature(completeSlots as Parameters<typeof slotsSignature>[0]),
    totalPriceRub: products.reduce((sum, item) => sum + item.priceRub, 0),
    compatibility: { overallStatus: 'unknown', items: [], checkedProductIds: [], source: 'backend' },
    products,
    productDetails: products,
    stale: false,
    priceChanged: false,
  }
}

beforeEach(() => {
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
})

afterEach(() => {
  vi.restoreAllMocks()
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
})

describe('deterministic configuration apply', () => {
  it('fills empty slots after backend validation and records a pre-apply snapshot', async () => {
    const validate = vi.fn(async (_request: ProposalValidationRequestModel) =>
      validResponse([card(1, 'cpu'), card(2, 'gpu')], { cpu: 1, gpu: 2 }),
    )
    const proposal = emptyProposal(
      [
        { slot: 'cpu', productId: 1, product: card(1, 'cpu') },
        { slot: 'gpu', productId: 2, product: card(2, 'gpu') },
      ],
      selectionSignature(useBuilderStore.getState().selections),
    )
    const target = targetFromProposal(proposal)
    const result = await applyTarget(target, { validate, requireConfirmation: true })
    expect(result.status).toBe('applied')
    expect(validate).toHaveBeenCalledTimes(1)
    const request = validate.mock.calls[0][0]
    expect(request.items).toEqual([
      { slot: 'cpu', product_id: 1 },
      { slot: 'gpu', product_id: 2 },
    ])
    expect(request.baseline_signature).toBe(request.current_signature)
    expect(request.operation).toBe('modify_slots')
    expect(request.allowed_slots).toEqual(['cpu', 'gpu', 'ram'])
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(1)
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(2)
    expect(undoSnapshotCount()).toBe(1)
    expect(latestAppliedSnapshot()?.slots.cpu).toBeNull()
  })

  it('requires confirmation before overwriting populated slots and preserves the old id', async () => {
    const oldGpu = builderProduct(50, 'gpu')
    useBuilderStore.getState().setProduct('gpu', oldGpu)
    useBuilderStore.setState({ editingBuildId: 77 })
    const validate = vi.fn(async (_request: ProposalValidationRequestModel) =>
      validResponse([card(2, 'gpu')], { gpu: 2 }),
    )
    const signature = selectionSignature(useBuilderStore.getState().selections)
    const target = targetFromProposal(
      emptyProposal([{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }], signature),
    )

    const first = await applyTarget(target, { validate, requireConfirmation: true })
    expect(first.status).toBe('needs_confirmation')
    if (first.status === 'needs_confirmation') {
      expect(first.conflicts).toEqual([
        expect.objectContaining({
          slot: 'gpu',
          operation: 'replace',
          oldProduct: expect.objectContaining({ name: 'Product 50' }),
          newProduct: expect.objectContaining({ name: 'Product 2' }),
        }),
      ])
    }
    expect(validate).toHaveBeenCalledTimes(1)
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(50)
    expect(undoSnapshotCount()).toBe(0)

    const second = await applyTarget(target, { validate, requireConfirmation: false })
    expect(second.status).toBe('applied')
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(2)
    // editingBuildId is preserved; no automatic save happens.
    expect(useBuilderStore.getState().editingBuildId).toBe(77)
    expect(undoSnapshotCount()).toBe(1)
    expect(latestAppliedSnapshot()).toEqual(
      expect.objectContaining({
        slots: {
          cpu: null,
          mobo: null,
          gpu: 50,
          ram: null,
          storage: null,
          psu: null,
          case: null,
          cooling: null,
        },
        editing_build_id: 77,
      }),
    )

    // Repeating the exact original proposal after a successful application is
    // recognized as already matching: no validation, no error, no duplicate
    // undo snapshot.
    const third = await applyTarget(target, { validate, requireConfirmation: false })
    expect(third.status).toBe('unchanged')
    expect(validate).toHaveBeenCalledTimes(2)
    expect(undoSnapshotCount()).toBe(1)
  })

  it('rejects a target whose baseline differs from the current draft', async () => {
    useBuilderStore.getState().setProduct('cpu', builderProduct(9, 'cpu'))
    const validate = vi.fn()
    const target = targetFromProposal(
      emptyProposal([{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }], 'cpu:-|mobo:-|gpu:-|ram:-|storage:-|psu:-|case:-|cooling:-'),
    )
    const result = await applyTarget(target, { validate, requireConfirmation: true })
    expect(result.status).toBe('stale')
    expect(validate).not.toHaveBeenCalled()
  })

  it('asks for renewed confirmation when the validated price changed', async () => {
    const proposal = emptyProposal(
      [{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }],
      selectionSignature(useBuilderStore.getState().selections),
    )
    const target = targetFromProposal(proposal)
    const priceChanged = await applyTarget(target, {
      validate: async () => ({
        ...validResponse([card(2, 'gpu')], { gpu: 2 }),
        valid: false,
        code: 'changed_price',
        reasons: ['price_changed'],
        priceChanged: true,
      }),
      requireConfirmation: true,
    })
    // The price change is never a silent apply and never a plain invalid result:
    // the offer stays intact, the validated total is kept separately and the
    // customer must confirm the fresh amount.
    expect(priceChanged.status).toBe('needs_confirmation')
    if (priceChanged.status !== 'needs_confirmation') {
      throw new Error('expected needs_confirmation')
    }
    expect(priceChanged.updatedTotalRub).toBe(10000)
    expect(priceChanged.target.totalPriceRub).toBe(20000)
    expect(priceChanged.target.currentTotalRub).toBe(10000)
    expect(priceChanged.target.expectedTotalRub).toBe(20000)
    expect(priceChanged.target.confirmedTotalRub).toBeNull()
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('invalidates a previous confirmation when the price changes again', async () => {
    const proposal = emptyProposal(
      [{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }],
      selectionSignature(useBuilderStore.getState().selections),
    )
    const target = targetFromProposal(proposal)
    // The customer confirmed the amount 10000 in the dialog; the catalogue moved
    // to 12000 before the confirmed request reached validation.
    const confirmTarget = {
      ...target,
      expectedTotalRub: 20000,
      currentTotalRub: 10000,
      confirmedTotalRub: 10000,
      frozenConfirmation: true,
    }
    const requests: ProposalValidationRequestModel[] = []
    const result = await applyTarget(confirmTarget, {
      validate: async (request) => {
        requests.push(request)
        return {
          ...validResponse([card(2, 'gpu', 12000)], { gpu: 2 }),
          valid: false,
          code: 'changed_price',
          reasons: ['price_changed'],
          priceChanged: true,
          totalPriceRub: 12000,
        }
      },
      requireConfirmation: true,
    })
    expect(requests[0].expected_total_rub).toBe(10000)
    expect(result.status).toBe('needs_confirmation')
    if (result.status !== 'needs_confirmation') throw new Error('expected needs_confirmation')
    expect(result.updatedTotalRub).toBe(12000)
    // Four separate values: offered / current validated / confirmed (cleared) / revision.
    expect(result.target.totalPriceRub).toBe(20000)
    expect(result.target.currentTotalRub).toBe(12000)
    expect(result.target.expectedTotalRub).toBe(10000)
    expect(result.target.confirmedTotalRub).toBeNull()
    expect(result.target.baseRevision).toBe(useBuilderStore.getState().revision)
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('rejects a stale validation response without applying anything', async () => {
    const proposal = emptyProposal(
      [{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }],
      selectionSignature(useBuilderStore.getState().selections),
    )
    const target = targetFromProposal(proposal)
    const stale = await applyTarget(target, {
      validate: async () => ({ ...validResponse([card(2, 'gpu')], { gpu: 2 }), stale: true }),
      requireConfirmation: true,
    })
    expect(stale.status).toBe('stale')
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('rejects a validation response missing a required product', async () => {
    const target = targetFromProposal(
      emptyProposal(
        [{ slot: 'gpu', productId: 2, product: card(2, 'gpu') }],
        selectionSignature(useBuilderStore.getState().selections),
      ),
    )
    const result = await applyTarget(target, {
      validate: async () => validResponse([], { gpu: 2 }),
      requireConfirmation: true,
    })
    expect(result).toEqual({
      status: 'invalid',
      code: 'unavailable_product',
      reasons: ['unavailable_product:2'],
    })
  })

  it('applies change sets only when their old ids match the draft', async () => {
    useBuilderStore.getState().setProduct('gpu', builderProduct(50, 'gpu'))
    const signature = selectionSignature(useBuilderStore.getState().selections)
    const staleSet: BuildChangeSetModel = {
      proposalId: 'c-1',
      title: 'Изменения',
      reason: '',
      baselineSignature: signature,
      changes: [
        {
          slot: 'gpu',
          operation: 'replace',
          oldProductId: 99,
          newProductId: 2,
          oldProduct: card(99, 'gpu'),
          newProduct: card(2, 'gpu'),
          reason: '',
        },
      ],
      totalBefore: null,
      totalAfter: null,
      compatibility: null,
      reversalOf: null,
      applyMode: 'review_replacements',
      outcome: 'changes',
      operation: 'modify_slots',
      allowedSlots: ['gpu'],
      removalAllowed: false,
    }
    expect(targetFromChangeSet(staleSet).stale).toBe(true)
    const result = await applyTarget(targetFromChangeSet(staleSet), {
      validate: vi.fn(),
      requireConfirmation: false,
    })
    expect(result.status).toBe('stale')
  })

  it('restores the exact previous selection through a rollback change set', async () => {
    const oldGpu = builderProduct(50, 'gpu')
    useBuilderStore.getState().setProduct('gpu', oldGpu)
    const applyNew = targetFromChangeSet({
      proposalId: 'c-1',
      title: 'Замена',
      reason: '',
      baselineSignature: selectionSignature(useBuilderStore.getState().selections),
      changes: [
        {
          slot: 'gpu',
          operation: 'replace',
          oldProductId: 50,
          newProductId: 2,
          oldProduct: card(50, 'gpu'),
          newProduct: card(2, 'gpu'),
          reason: '',
        },
      ],
      totalBefore: 10000,
      totalAfter: 10000,
      compatibility: null,
      reversalOf: null,
      applyMode: 'review_replacements',
      outcome: 'changes',
      operation: 'modify_slots',
      allowedSlots: ['gpu'],
      removalAllowed: false,
    })
    expect(
      (await applyTarget(applyNew, {
        validate: async () => validResponse([card(2, 'gpu')], { gpu: 2 }),
        requireConfirmation: false,
      })).status,
    ).toBe('applied')

    const rollback = targetFromChangeSet({
      proposalId: 'r-1',
      title: 'Возврат',
      reason: '',
      baselineSignature: selectionSignature(useBuilderStore.getState().selections),
      changes: [
        {
          slot: 'gpu',
          operation: 'replace',
          oldProductId: 2,
          newProductId: 50,
          oldProduct: card(2, 'gpu'),
          newProduct: card(50, 'gpu'),
          reason: '',
        },
      ],
      totalBefore: 10000,
      totalAfter: 10000,
      compatibility: null,
      reversalOf: 'c-1',
      applyMode: 'review_replacements',
      outcome: 'changes',
      operation: 'rollback',
      allowedSlots: ['gpu'],
      removalAllowed: true,
    })
    expect(
      (await applyTarget(rollback, {
        validate: async () => validResponse([card(50, 'gpu')], { gpu: 50 }),
        requireConfirmation: false,
      })).status,
    ).toBe('applied')
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(50)
    expect(undoSnapshotCount()).toBe(2)
  })

  it('preserves existing draft components when proposal references lack presentation metadata', async () => {
    const existingCpu = builderProduct(1, 'cpu')
    useBuilderStore.getState().setProduct('cpu', existingCpu)
    const signature = selectionSignature(useBuilderStore.getState().selections)
    const proposal: BuildProposalModel = {
      ...emptyProposal(
        [
          { slot: 'cpu', productId: 1, product: null },
          { slot: 'gpu', productId: 2, product: null },
        ],
        signature,
      ),
      totalPriceRub: 30000,
    }
    const target = targetFromProposal(proposal)
    expect(target.slots.cpu).toBe(1)
    expect(target.slots.gpu).toBe(2)
    expect(target.conflicts.some((conflict) => conflict.slot === 'cpu')).toBe(false)

    const validate = vi.fn(async (_request: ProposalValidationRequestModel) =>
      validResponse([card(1, 'cpu', 20000), card(2, 'gpu', 10000)], { cpu: 1, gpu: 2 }),
    )
    const result = await applyTarget(target, { validate, requireConfirmation: false })
    expect(result.status).toBe('applied')
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(1)
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(2)
    expect(useBuilderStore.getState().selections.mobo).toBeNull()
  })

  it('maps a validated card to a configurator product only for valid data', () => {
    expect(configuratorProduct('gpu', card(2, 'gpu'))?.id).toBe(2)
    expect(configuratorProduct('gpu', { ...card(2, 'gpu'), priceRub: Number.NaN })).toBeNull()
  })
})

describe('bounded session-scoped rollback snapshots', () => {
  const withSelection = (slot: 'cpu' | 'gpu', id: number): BuilderSelections => {
    const selections = emptyBuilderSelections()
    selections[slot] = builderProduct(id, slot)
    return selections
  }

  it('keeps at most five snapshots', () => {
    for (let index = 1; index <= 7; index += 1) {
      recordAppliedSnapshot(withSelection('cpu', index), null)
    }
    expect(undoSnapshotCount()).toBe(5)
    expect(latestAppliedSnapshot()?.slots.cpu).toBe(7)
    const stored = JSON.parse(sessionStorage.getItem('pc-builder-ai-undo') as string) as unknown[]
    expect(stored).toHaveLength(5)
  })

  it('discards snapshots of another account and cannot restore them', () => {
    recordAppliedSnapshot(withSelection('gpu', 50), null)
    expect(latestAppliedSnapshot()?.slots.gpu).toBe(50)
    useAccountStore.setState({
      accounts: {
        alice: {
          account: {
            id: 'alice',
            email: 'alice@example.test',
            username: 'alice',
            displayName: 'alice',
            avatar: '',
            createdAt: 0,
          },
        },
      },
      activeAccountId: 'alice',
      sessionPhase: 'authenticated',
    })
    expect(latestAppliedSnapshot()).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('ignores tampered storage entries', () => {
    sessionStorage.setItem(
      'pc-builder-ai-undo',
      JSON.stringify([
        { version: 1, ownerAccountId: null, generation: 0, editingBuildId: null, capturedAt: 1, slots: { cpu: -5 } },
        { version: 99, ownerAccountId: null, generation: 0, editingBuildId: null, capturedAt: 1, slots: { cpu: 1 } },
      ]),
    )
    expect(latestAppliedSnapshot()).toBeNull()
  })
})
