import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyTarget, targetFromProposal, slotsSignature } from './applyProposal'
import {
  confirmProposalApplied,
  parseProposalAppliedResponse,
  serializeProposalAppliedRequest,
} from './useValidateProposal'
import { clearUndoSnapshots, undoSnapshotCount } from './undoProposal'
import { useAccountStore } from '../../stores/accountStore'
import { selectionSignature, useBuilderStore } from '../../stores/builderStore'
import type { BuildProposalModel, ProductCardModel } from './types'
import type { ProposalValidationResponseModel } from './contracts'

const card = (id: number, slot: 'cpu' | 'gpu'): ProductCardModel => ({
  productId: id,
  slug: `p-${id}`,
  name: `Product ${id}`,
  categorySlug: slot,
  categoryName: slot === 'cpu' ? 'Процессоры' : 'Видеокарты',
  productTypeName: slot,
  manufacturerName: 'Brand',
  imageUrl: `/media/${id}.jpg`,
  priceRub: 10000,
  shortSpecs: ['spec'],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 5,
  productUrl: `/products/p-${id}`,
})

const validResponse = (products: ProductCardModel[]): ProposalValidationResponseModel => {
  const slots = {
    cpu: null,
    mobo: null,
    gpu: null,
    ram: null,
    storage: null,
    psu: null,
    case: null,
    cooling: null,
    ...Object.fromEntries(products.map((item) => [item.categorySlug, item.productId])),
  } as Record<string, number | null>
  return {
    valid: true,
    code: 'ok',
    stage: 'ok',
    affectedSlots: [],
    reasons: [],
    slots: slots as ProposalValidationResponseModel['slots'],
    signature: slotsSignature(slots as Parameters<typeof slotsSignature>[0]),
    totalPriceRub: products.reduce((sum, item) => sum + item.priceRub, 0),
    compatibility: { overallStatus: 'unknown', items: [], checkedProductIds: [], source: 'backend' },
    products,
    productDetails: products,
    stale: false,
    priceChanged: false,
    confirmationToken: 'cnf_token_1',
  }
}

const proposal = (signature: string): BuildProposalModel => ({
  proposalId: 'prp_wire_1',
  title: 'Предложенная конфигурация',
  reason: '',
  items: [
    { slot: 'cpu', productId: 1, product: card(1, 'cpu') },
    { slot: 'gpu', productId: 2, product: card(2, 'gpu') },
  ],
  missingSlots: [],
  totalPriceRub: 20000,
  compatibility: null,
  baselineSignature: signature,
  applyMode: 'review_replacements',
  editingBuildId: null,
  operation: 'modify_slots',
  allowedSlots: ['cpu', 'gpu'],
  removalAllowed: false,
})

beforeEach(() => {
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
})

describe('proposal confirmation wire contract', () => {
  it('serializes every identifier into the exact snake_case backend contract', () => {
    const wire = serializeProposalAppliedRequest({
      proposalId: 'prp_1',
      confirmationToken: 'cnf_1',
      draftId: 'draft_1',
      draftRevision: 4,
      signature: 'cpu:1|gpu:2',
    })
    expect(wire).toEqual({
      proposal_id: 'prp_1',
      confirmation_token: 'cnf_1',
      draft_id: 'draft_1',
      draft_revision: 4,
      signature: 'cpu:1|gpu:2',
    })
    // No camelCase keys may leak into the strict (`extra="forbid"`) request.
    expect(Object.keys(wire).some((key) => /[A-Z]/.test(key))).toBe(false)
  })

  it('sends the actual serialized body over HTTP and inspects applied=true', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ applied: true, code: null }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await confirmProposalApplied({
      proposalId: 'prp_1',
      confirmationToken: 'cnf_1',
      draftId: 'draft_1',
      draftRevision: 3,
      signature: 'cpu:1|gpu:2',
    })

    expect(result).toEqual({
      applied: true,
      code: null,
      priceChanged: false,
      totalPriceRub: null,
      confirmationToken: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/ai/proposals/applied')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      proposal_id: 'prp_1',
      confirmation_token: 'cnf_1',
      draft_id: 'draft_1',
      draft_revision: 3,
      signature: 'cpu:1|gpu:2',
    })
  })

  it('maps an applied=false changed_price response without pretending success', () => {
    const parsed = parseProposalAppliedResponse({
      applied: false,
      code: 'changed_price',
      total_price_rub: '21500.00',
      confirmation_token: 'cnf_fresh',
    })
    expect(parsed).toEqual({
      applied: false,
      code: 'changed_price',
      priceChanged: true,
      totalPriceRub: 21500,
      confirmationToken: 'cnf_fresh',
    })
  })
})

describe('proposal confirmation acknowledgement failures', () => {
  it('keeps the applied local change when the server answers applied=false', async () => {
    const validate = vi.fn(async () => validResponse([card(1, 'cpu'), card(2, 'gpu')]))
    const confirmApplied = vi.fn(async () => ({
      applied: false,
      code: 'changed_price',
      priceChanged: true,
      totalPriceRub: 21500,
      confirmationToken: 'cnf_fresh',
    }))
    const target = targetFromProposal(proposal(selectionSignature(useBuilderStore.getState().selections)))

    const result = await applyTarget(target, {
      validate,
      confirmApplied,
      requireConfirmation: true,
    })

    expect(result.status).toBe('applied')
    if (result.status !== 'applied') throw new Error('expected applied')
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(1)
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(2)
    expect(undoSnapshotCount()).toBe(1)
    expect(result.acknowledgement).toEqual(
      expect.objectContaining({
        status: 'failed',
        code: 'changed_price',
        priceChanged: true,
        updatedTotalRub: 21500,
        confirmationToken: 'cnf_fresh',
      }),
    )
    const ack = result.acknowledgement
    if (!ack || ack.status !== 'failed') throw new Error('expected failed acknowledgement')
    // Retry carries the full identifiers, including the fresh token.
    expect(ack.request).toEqual(
      expect.objectContaining({
        proposalId: 'prp_wire_1',
        confirmationToken: 'cnf_token_1',
        draftRevision: expect.any(Number),
        signature: 'cpu:1|mobo:-|gpu:2|ram:-|storage:-|psu:-|case:-|cooling:-',
      }),
    )
  })

  it('keeps the applied local change when the acknowledgement request throws', async () => {
    const validate = vi.fn(async () => validResponse([card(1, 'cpu'), card(2, 'gpu')]))
    const confirmApplied = vi.fn(async () => {
      throw new Error('network down')
    })
    const target = targetFromProposal(proposal(selectionSignature(useBuilderStore.getState().selections)))

    const result = await applyTarget(target, {
      validate,
      confirmApplied,
      requireConfirmation: true,
    })

    expect(result.status).toBe('applied')
    if (result.status !== 'applied') throw new Error('expected applied')
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(1)
    expect(useBuilderStore.getState().selections.gpu?.id).toBe(2)
    expect(result.acknowledgement).toEqual(
      expect.objectContaining({ status: 'failed', code: 'network' }),
    )
  })

  it('reports an already matching draft as already applied without a new mutation', async () => {
    const validate = vi.fn(async () => validResponse([card(1, 'cpu'), card(2, 'gpu')]))
    const target = targetFromProposal(proposal(selectionSignature(useBuilderStore.getState().selections)))
    await applyTarget(target, { validate, requireConfirmation: false })
    const repeat = await applyTarget(target, {
      validate,
      confirmApplied: vi.fn(async () => ({ applied: true })),
      requireConfirmation: false,
    })
    expect(repeat).toEqual({ status: 'unchanged', alreadyApplied: true })
    expect(undoSnapshotCount()).toBe(1)
    expect(validate).toHaveBeenCalledTimes(1)
  })
})
