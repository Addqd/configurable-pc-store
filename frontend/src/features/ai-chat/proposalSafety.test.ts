import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Product } from '../../data/product'
import {
  CATALOG_CATEGORY_MAP,
  emptyBuilderSelections,
  selectionSignature,
  useBuilderStore,
  type BuilderSelections,
} from '../../stores/builderStore'
import {
  applyTarget,
  slotsSignature,
  targetFromChangeSet,
  targetFromProposal,
  type ApplyTarget,
} from './applyProposal'
import { parseToolResult } from './contracts'
import { PreliminaryTextGate } from './preliminaryText'
import {
  SmoothScrollFollower,
  computeFollowTarget,
  READING_MARGIN_PX,
} from './scrollFollower'
import { clearUndoSnapshots, latestAppliedSnapshotContext, undoSnapshotCount } from './undoProposal'
import type {
  BuildChangeSetModel,
  BuildProposalModel,
  ChatResult,
  ProductCardModel,
  Slot,
} from './types'
import type { ProposalValidationResponseModel } from './contracts'

const card = (id: number, slot: Slot, name: string, price: number): ProductCardModel => ({
  productId: id,
  slug: `p-${id}`,
  name,
  categorySlug: slot,
  categoryName: slot,
  productTypeName: slot,
  manufacturerName: 'Brand',
  imageUrl: `/media/${id}.jpg`,
  priceRub: price,
  shortSpecs: [],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 5,
  productUrl: `/products/p-${id}`,
})

function builderProduct(id: number, slot: Slot, name: string, price: number): Product {
  return {
    id,
    slug: `p-${id}`,
    name,
    price,
    image: `/media/${id}.jpg`,
    category: CATALOG_CATEGORY_MAP[slot],
    type: slot,
    manufacturer: 'Brand',
    rating: 0,
    reviewCount: 0,
    addedAt: '',
    specs: [],
    shortSpecs: [],
    categorySlug: slot,
  }
}

// Representative fixture: seven installed components, missing GPU, Samsung
// 990 PRO 1 TB installed (11 990 RUB), current total 88 930 RUB.
const SEVEN: BuilderSelections = (() => {
  const selections = emptyBuilderSelections()
  selections.cpu = builderProduct(1, 'cpu', 'CPU 1', 32940)
  selections.mobo = builderProduct(2, 'mobo', 'Board 2', 15000)
  selections.ram = builderProduct(3, 'ram', 'RAM 3', 8000)
  selections.storage = builderProduct(4, 'storage', 'Samsung 990 PRO 1 ТБ', 11990)
  selections.psu = builderProduct(5, 'psu', 'PSU 5', 12000)
  selections.case = builderProduct(6, 'case', 'Case 6', 5000)
  selections.cooling = builderProduct(7, 'cooling', 'Cooler 7', 4000)
  return selections
})()

const SAMSUNG = card(4, 'storage', 'Samsung 990 PRO 1 ТБ', 11990)
const WD = card(8, 'storage', 'WD Black SN850X 2 ТБ', 16990)

function fixtureTotal(selections: BuilderSelections): number {
  return Object.values(selections).reduce((sum, item) => sum + (item?.price ?? 0), 0)
}

function responseFor(
  slots: Record<Slot, number | null>,
  products: ProductCardModel[],
  overrides: Partial<ProposalValidationResponseModel> = {},
): ProposalValidationResponseModel {
  return {
    valid: true,
    code: 'ok',
    stage: 'ok',
    affectedSlots: [],
    reasons: [],
    slots,
    signature: slotsSignature(slots),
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

function currentFixtureSlots(): Record<Slot, number | null> {
  const selections = useBuilderStore.getState().selections
  const slots = {} as Record<Slot, number | null>
  for (const slot of ['cpu', 'mobo', 'gpu', 'ram', 'storage', 'psu', 'case', 'cooling'] as const) {
    slots[slot] = selections[slot]?.id ?? null
  }
  return slots
}

function storageChangeset(
  oldId: number,
  newId: number,
  products: ProductCardModel[],
  overrides: Partial<BuildChangeSetModel> = {},
): BuildChangeSetModel {
  const selections = useBuilderStore.getState().selections
  return {
    proposalId: 'c-1',
    title: 'Замена накопителя',
    reason: '',
    baselineSignature: selectionSignature(selections),
    changes: [
      {
        slot: 'storage',
        operation: 'replace',
        oldProductId: oldId,
        newProductId: newId,
        oldProduct: products.find((item) => item.productId === oldId) ?? null,
        newProduct: products.find((item) => item.productId === newId) ?? null,
        reason: '',
      },
    ],
    totalBefore: 88930,
    totalAfter: 93930,
    compatibility: null,
    reversalOf: null,
    applyMode: 'review_replacements',
    outcome: 'changes',
    operation: 'modify_slots',
    allowedSlots: ['storage'],
    removalAllowed: false,
    ...overrides,
  }
}

function proposalFor(
  items: BuildProposalModel['items'],
  overrides: Partial<BuildProposalModel> = {},
): BuildProposalModel {
  const selections = useBuilderStore.getState().selections
  return {
    proposalId: 'p-1',
    title: 'Предложение',
    reason: '',
    items,
    missingSlots: [],
    totalPriceRub: 93930,
    compatibility: null,
    baselineSignature: selectionSignature(selections),
    applyMode: 'review_replacements',
    editingBuildId: null,
    operation: 'modify_slots',
    allowedSlots: ['storage'],
    removalAllowed: false,
    ...overrides,
  }
}

beforeEach(() => {
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.setState({
    selections: SEVEN,
    editingBuildId: null,
    draftOwnerAccountId: null,
    verification: null,
    draftId: 'draft-a',
    revision: 3,
  })
})

describe('representative configurator fixture', () => {
  it('has seven components and a total of 88 930 RUB', () => {
    expect(fixtureTotal(SEVEN)).toBe(88930)
    expect(SEVEN.gpu).toBeNull()
    expect(SEVEN.storage?.name).toBe('Samsung 990 PRO 1 ТБ')
  })
})

describe('proposal target safety', () => {
  it('replaces only the storage slot when Samsung is replaced by WD', () => {
    const target = targetFromProposal(
      proposalFor([{ slot: 'storage', productId: 8, product: WD }], {
        totalPriceRub: 93930,
      }),
    )
    expect(target.unauthorized).toBeFalsy()
    expect(target.stale).toBeFalsy()
    expect(target.slots.storage).toBe(8)
    for (const slot of ['cpu', 'mobo', 'ram', 'psu', 'case', 'cooling'] as const) {
      expect(target.slots[slot]).toBe(SEVEN[slot]?.id)
    }
    expect(target.slots.gpu).toBeNull()
    expect(target.conflicts).toHaveLength(1)
    expect(target.conflicts[0].slot).toBe('storage')
    expect(target.conflicts[0].operation).toBe('replace')
    expect(target.slots).toEqual({ ...currentFixtureSlots(), storage: 8 })
  })

  it('preserves omitted components of a partial proposal', () => {
    const target = targetFromProposal(
      proposalFor([{ slot: 'storage', productId: 8, product: WD }]),
    )
    expect(target.slots.gpu).toBeNull()
    expect(target.slots.cpu).toBe(SEVEN.cpu?.id)
    expect(target.conflicts.map((conflict) => conflict.slot)).toEqual(['storage'])
  })

  it('never treats a null/omitted component as a removal without authorization', () => {
    const same = proposalFor([
      { slot: 'storage', productId: 4, product: SAMSUNG },
      { slot: 'cpu', productId: null, product: null },
    ])
    const target = targetFromProposal(same)
    expect(target.slots.cpu).toBe(SEVEN.cpu?.id)
    expect(target.conflicts).toHaveLength(0)
    expect(target.unauthorized).toBeFalsy()
  })

  it('marks unexpected slots as unauthorized', () => {
    const target = targetFromProposal(
      proposalFor([
        { slot: 'storage', productId: 8, product: WD },
        { slot: 'gpu', productId: 9, product: card(9, 'gpu', 'GPU 9', 50000) },
      ]),
    )
    expect(target.unauthorized).toBe(true)
    expect(target.slots.gpu).toBeNull()
  })

  it('rejects a review/general proposal that tries to change the build', () => {
    const target = targetFromProposal(
      proposalFor([{ slot: 'storage', productId: 8, product: WD }], {
        operation: 'review',
      }),
    )
    expect(target.unauthorized).toBe(true)
  })

  it('allows an authorized removal only for an explicit removal operation', () => {
    const removal = targetFromChangeSet({
      ...storageChangeset(4, 8, [SAMSUNG, WD]),
      changes: [
        {
          slot: 'storage',
          operation: 'remove',
          oldProductId: 4,
          newProductId: null,
          oldProduct: SAMSUNG,
          newProduct: null,
          reason: '',
        },
      ],
      operation: 'modify_slots',
      allowedSlots: ['storage'],
      removalAllowed: true,
    })
    expect(removal.slots.storage).toBeNull()
    expect(removal.conflicts[0].operation).toBe('remove')
    const forbidden = targetFromChangeSet({
      ...storageChangeset(4, 8, [SAMSUNG, WD]),
      changes: [
        {
          slot: 'storage',
          operation: 'remove',
          oldProductId: 4,
          newProductId: null,
          oldProduct: SAMSUNG,
          newProduct: null,
          reason: '',
        },
      ],
      removalAllowed: false,
    })
    expect(forbidden.unauthorized).toBe(true)
    expect(forbidden.slots.storage).toBe(4)
  })
})

describe('apply lifecycle', () => {
  it('validates BEFORE showing the destructive confirmation and freezes the target', async () => {
    const validate = vi.fn(async () => responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD]))
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const first = await applyTarget(target, { validate, requireConfirmation: true })
    expect(validate).toHaveBeenCalledTimes(1)
    expect(first.status).toBe('needs_confirmation')
    if (first.status === 'needs_confirmation') {
      expect(first.target.slots.storage).toBe(8)
      expect(first.target.conflicts[0].oldProduct?.name).toBe('Samsung 990 PRO 1 ТБ')
    }
    // Draft is untouched while the confirmation is open.
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(undoSnapshotCount()).toBe(0)

    const confirm = await applyTarget(
      first.status === 'needs_confirmation' ? first.target : target,
      { validate, requireConfirmation: false },
    )
    expect(confirm.status).toBe('applied')
    expect(validate).toHaveBeenCalledTimes(2)
    expect(useBuilderStore.getState().selections.storage?.id).toBe(8)
    expect(useBuilderStore.getState().selections.cpu?.id).toBe(SEVEN.cpu?.id)
    expect(useBuilderStore.getState().selections.gpu).toBeNull()
    expect(undoSnapshotCount()).toBe(1)
    const context = latestAppliedSnapshotContext()
    expect(context?.previous.slots.storage).toBe(4)
    expect(context?.post.slots.storage).toBe(8)
    expect(context?.previous.draft_id).toBe('draft-a')
  })

  it('suspends on a draft switch before confirmation', async () => {
    const validate = vi.fn()
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    // Another draft with identical selections is still a different draft.
    useBuilderStore.setState({ draftId: 'draft-b' })
    const result = await applyTarget(target, { validate, requireConfirmation: true })
    expect(result.status).toBe('stale')
    expect(validate).not.toHaveBeenCalled()
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
  })

  it('suspends when the draft changes during asynchronous validation', async () => {
    let resolveValidation: (value: ProposalValidationResponseModel) => void = () => undefined
    const validate = vi.fn(
      () =>
        new Promise<ProposalValidationResponseModel>((resolve) => {
          resolveValidation = resolve
        }),
    )
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const pending = applyTarget(target, { validate, requireConfirmation: false })
    // User changes the draft while validation is in flight.
    useBuilderStore.getState().removeProduct('case')
    resolveValidation(responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD]))
    const result = await pending
    expect(result.status).toBe('stale')
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(useBuilderStore.getState().selections.case).toBeNull()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('rejects changed selections while the confirmation dialog is open', async () => {
    const validate = vi.fn(async () => responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD]))
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const first = await applyTarget(target, { validate, requireConfirmation: true })
    expect(first.status).toBe('needs_confirmation')
    // Draft changes while the dialog is open.
    useBuilderStore.getState().setProduct('psu', builderProduct(55, 'psu', 'PSU 55', 13000))
    const frozen = first.status === 'needs_confirmation' ? first.target : target
    const confirmed = await applyTarget(frozen, { validate, requireConfirmation: false })
    expect(confirmed.status).toBe('stale')
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(useBuilderStore.getState().selections.psu?.id).toBe(55)
    expect(undoSnapshotCount()).toBe(0)
  })

  it('leaves the draft unchanged on cancelled, invalid or failed application', async () => {
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const invalid = await applyTarget(target, {
      validate: async () =>
        responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD], {
          valid: false,
          code: 'unauthorized_operation',
          reasons: ['unexpected_slot:gpu'],
        }),
      requireConfirmation: false,
    })
    expect(invalid).toEqual({
      status: 'invalid',
      code: 'unauthorized_operation',
      reasons: ['unexpected_slot:gpu'],
    })
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(undoSnapshotCount()).toBe(0)

    const network = await applyTarget(target, {
      validate: async () => {
        throw new Error('network down')
      },
      requireConfirmation: false,
    })
    expect(network).toEqual({
      status: 'failed',
      errorKind: 'network',
      errorKey: 'ai_chat.apply.errors.network',
    })
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)

    const service = await applyTarget(target, {
      validate: async () => {
        throw Object.assign(new Error('boom'), { status: 503 })
      },
      requireConfirmation: false,
    })
    expect(service.status).toBe('failed')
    if (service.status === 'failed') {
      expect(service.errorKey).toBe('ai_chat.apply.errors.validationService')
    }

    const auth = await applyTarget(target, {
      validate: async () => {
        throw Object.assign(new Error('unauthorized'), { status: 401 })
      },
      requireConfirmation: false,
    })
    expect(auth.status).toBe('failed')
    if (auth.status === 'failed') {
      expect(auth.errorKey).toBe('ai_chat.apply.errors.unauthorized')
    }
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(undoSnapshotCount()).toBe(0)
  })

  it('distinguishes stale, changed price and unavailable product codes', async () => {
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const stale = await applyTarget(target, {
      validate: async () =>
        responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD], {
          stale: true,
          valid: false,
          code: 'changed_draft',
        }),
      requireConfirmation: false,
    })
    expect(stale.status).toBe('stale')

    const price = await applyTarget(target, {
      validate: async () =>
        responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD], {
          valid: false,
          code: 'changed_price',
          priceChanged: true,
        }),
      requireConfirmation: false,
    })
    // A changed price is never applied silently and is never a plain invalid
    // result: both totals are shown and the fresh amount must be confirmed.
    expect(price.status).toBe('needs_confirmation')
    if (price.status !== 'needs_confirmation') {
      throw new Error('expected needs_confirmation')
    }
    expect(price.updatedTotalRub).toBe(16990)
    expect(price.target.totalPriceRub).toBe(93930)
    expect(price.target.currentTotalRub).toBe(16990)
    expect(price.target.confirmedTotalRub).toBeNull()
    expect(useBuilderStore.getState().selections.storage?.id).toBe(4)
    expect(undoSnapshotCount()).toBe(0)

    const unavailable = await applyTarget(target, {
      validate: async () => responseFor({ ...currentFixtureSlots(), storage: 8 }, []),
      requireConfirmation: false,
    })
    expect(unavailable.status).toBe('invalid')
    if (unavailable.status === 'invalid') {
      expect(unavailable.code).toBe('unavailable_product')
    }
  })

  it('never applies an unchanged proposal and never calls validation', async () => {
    const validate = vi.fn()
    const target = targetFromProposal(
      proposalFor([{ slot: 'storage', productId: 4, product: SAMSUNG }]),
    )
    const result = await applyTarget(target, { validate, requireConfirmation: true })
    expect(result.status).toBe('unchanged')
    expect(validate).not.toHaveBeenCalled()
    expect(undoSnapshotCount()).toBe(0)
  })

  it('prevents duplicate application of the same frozen target', async () => {
    const validate = vi.fn(async () => responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD]))
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    const first = await applyTarget(target, { validate, requireConfirmation: false })
    expect(first.status).toBe('applied')
    // Reuse the exact original proposal target received by the customer — no
    // artificial baselineSignature substitution.
    const second = await applyTarget(target, { validate, requireConfirmation: false })
    expect(second.status).toBe('unchanged')
    expect(validate).toHaveBeenCalledTimes(1)
    expect(undoSnapshotCount()).toBe(1)
  })

  it('keeps different drafts with identical selections distinct', async () => {
    const validate = vi.fn(async () => responseFor({ ...currentFixtureSlots(), storage: 8 }, [WD]))
    const target = targetFromChangeSet(storageChangeset(4, 8, [SAMSUNG, WD]))
    useBuilderStore.setState({ draftId: 'draft-other' })
    expect(matchesDraft(target)).toBe(false)
    const result = await applyTarget(target, { validate, requireConfirmation: false })
    expect(result.status).toBe('stale')
    expect(validate).not.toHaveBeenCalled()
  })
})

function matchesDraft(target: ApplyTarget): boolean {
  const state = useBuilderStore.getState()
  return (target.draftId ?? state.draftId) === state.draftId
}

describe('coordinated reveal follower', () => {
  it('stays stationary while revealed content fits and never follows unrevealed height', () => {
    const metrics = { scrollTop: 0, scrollHeight: 5000, clientHeight: 400 }
    expect(computeFollowTarget(metrics, 350)).toBe(0)
    expect(computeFollowTarget(metrics, 400)).toBe(0)
    expect(computeFollowTarget(metrics, 500)).toBe(500 - 400 + READING_MARGIN_PX)
    expect(computeFollowTarget({ ...metrics, scrollTop: 100 }, 500)).toBe(
      500 - 400 + READING_MARGIN_PX,
    )
  })

  it('follows the revealed boundary instead of scrollHeight and never jumps on completion', () => {
    const frames = new Map<number, FrameRequestCallback>()
    const raf = (cb: FrameRequestCallback) => {
      const id = frames.size + 1
      frames.set(id, cb)
      return id
    }
    vi.stubGlobal('requestAnimationFrame', raf)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const runFrame = (time: number) => {
      const entries = [...frames.entries()]
      frames.clear()
      for (const [, cb] of entries) cb(time)
    }

    const state = { scrollTop: 0, scrollHeight: 5000, clientHeight: 400 }
    const scroller = {
      get scrollTop() {
        return state.scrollTop
      },
      set scrollTop(value: number) {
        state.scrollTop = value
      },
      get scrollHeight() {
        return state.scrollHeight
      },
      get clientHeight() {
        return state.clientHeight
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 400 } as DOMRect),
    } as unknown as HTMLElement
    const anchor = { bottom: 300 }
    const anchorElement = {
      // A real element moves up as the container scrolls; its content bottom is
      // `anchor.bottom`, so its viewport rect depends on the scroll offset.
      getBoundingClientRect: () =>
        ({
          top: anchor.bottom - state.scrollTop - 20,
          bottom: anchor.bottom - state.scrollTop,
        }) as DOMRect,
    } as unknown as HTMLElement

    const follower = new SmoothScrollFollower()
    follower.setAnchorResolver(() => anchorElement)
    follower.attach(scroller)
    follower.follow() // initial open snap goes to bottom (legacy container open)
    followReset(follower, scroller, state, () => anchorElement)
    // Revealed content fits: viewport stays stationary despite huge scrollHeight.
    anchor.bottom = 350
    follower.noteContentChanged()
    runFrame(10)
    expect(state.scrollTop).toBe(0)
    // Revealed content grows past the reading boundary: follows the boundary.
    anchor.bottom = 600
    follower.noteContentChanged()
    for (let i = 0; i < 40 && frames.size > 0; i += 1) runFrame(20 + i * 16)
    expect(state.scrollTop).toBeLessThan(260)
    expect(state.scrollTop).toBeGreaterThan(200)
    // Completion (content ending) never jumps to scrollHeight.
    follower.noteContentChanged()
    for (let i = 0; i < 10; i += 1) runFrame(1000 + i * 16)
    expect(state.scrollTop).toBeLessThan(400)
    vi.unstubAllGlobals()
  })

  it('suspends immediately on a small deliberate upward scroll', () => {
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = frames.size + 1
      frames.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const state = { scrollTop: 700, scrollHeight: 5000, clientHeight: 400 }
    const scroller = {
      get scrollTop() {
        return state.scrollTop
      },
      set scrollTop(value: number) {
        state.scrollTop = value
      },
      get scrollHeight() {
        return state.scrollHeight
      },
      get clientHeight() {
        return state.clientHeight
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 400 } as DOMRect),
    } as unknown as HTMLElement
    const follower = new SmoothScrollFollower()
    follower.attach(scroller)
    follower.follow()
    // Small upward movement by the user: even 10px suspends following at once.
    state.scrollTop = 690
    follower.handleScroll()
    expect(follower.isPinned).toBe(false)
    expect(frames.size).toBe(0)
    // Growing content does not force the reader back down.
    follower.noteContentChanged()
    expect(state.scrollTop).toBe(690)
    expect(frames.size).toBe(0)
    vi.unstubAllGlobals()
  })
})

function followReset(
  follower: SmoothScrollFollower,
  scroller: HTMLElement,
  state: { scrollTop: number },
  resolver: () => HTMLElement,
): void {
  // Opening snap is only relevant when the dialog first mounts; reset to a
  // stable reading position for the animation assertions.
  follower.detach()
  state.scrollTop = 0
  follower.attach(scroller)
  follower.setAnchorResolver(resolver)
  ;(follower as unknown as { initialSnapPending: boolean }).initialSnapPending = false
}

describe('preliminary text gate', () => {
  it('buffers preliminary text before a tool call and discards it silently', () => {
    const gate = new PreliminaryTextGate()
    gate.messageStart('m1')
    // Preliminary planning text never crosses the presentation boundary.
    expect(gate.consumeDelta('m1', 'Let me plan the tool call')).toBe('')
    gate.messageEnd('m1')
    expect(gate.hadPreliminaryText).toBe(true)
    expect(gate.toolCallStarted()).toBe(true)
    expect(gate.flushAtFinish()).toBe('')
    expect(gate.isDiscarded('m1')).toBe(true)
    gate.messageStart('m2')
    expect(gate.isDiscarded('m2')).toBe(false)
    // The final answer after a delegation streams live.
    expect(gate.consumeDelta('m2', 'Готово')).toBe('Готово')
    expect(gate.toolCallStarted()).toBe(false)
  })

  it('releases buffered text at finish when no tool call follows', () => {
    const gate = new PreliminaryTextGate()
    gate.messageStart('m1')
    expect(gate.consumeDelta('m1', 'Ответ')).toBe('')
    expect(gate.flushAtFinish()).toBe('Ответ')
    expect(gate.isDiscarded('m1')).toBe(false)
  })
})

describe('unchanged payload parsing', () => {
  it('maps an unchanged builder result to a dedicated non-actionable result', () => {
    const parsed = parseToolResult(
      'delegate_to_builder',
      JSON.stringify({
        agent: 'builder',
        invoked: true,
        unchanged: true,
        unchanged_message:
          'Samsung 990 PRO 1 ТБ уже установлен в твоей сборке. Менять ничего не нужно. Текущая стоимость сборки — 88 930 ₽.',
        notes: [],
        error: null,
      }),
      'base-1',
    )
    expect(parsed.failed).toBe(false)
    expect(parsed.results).toHaveLength(1)
    const result = parsed.results[0] as ChatResult
    expect(result.kind).toBe('unchanged')
    if (result.kind === 'unchanged') {
      expect(result.message).toContain('уже установлен')
    }
  })

  it('never maps an empty change set to an actionable change card', () => {
    const parsed = parseToolResult(
      'delegate_to_builder',
      JSON.stringify({
        agent: 'builder',
        invoked: true,
        build_changeset: {
          proposal_id: 'c-1',
          title: 'Изменения',
          reason: '',
          baseline_signature: 'sig',
          changes: [],
          total_before: 88930,
          total_after: 88930,
          apply_mode: 'review_replacements',
          outcome: 'unchanged',
        },
        notes: [],
        error: null,
      }),
      'base-2',
    )
    expect(parsed.results.map((item) => item.kind)).toEqual(['unchanged'])
    expect(parsed.results.some((item) => item.kind === 'build_changeset')).toBe(false)
  })
})

describe('localized application-owned strings', () => {
  it('provides localized slot labels without raw slot names', async () => {
    const { i18n } = await import('../../i18n')
    const ru = i18n.getFixedT('ru')
    const en = i18n.getFixedT('en')
    expect(ru('ai_chat.slots.cpu')).toBe('Процессор')
    expect(ru('ai_chat.slots.gpu')).toBe('Видеокарта')
    expect(ru('ai_chat.slots.mobo')).toBe('Материнская плата')
    expect(ru('ai_chat.slots.ram')).toBe('Оперативная память')
    expect(ru('ai_chat.slots.storage')).toBe('Накопитель')
    expect(ru('ai_chat.slots.psu')).toBe('Блок питания')
    expect(ru('ai_chat.slots.case')).toBe('Корпус')
    expect(ru('ai_chat.slots.cooling')).toBe('Охлаждение')
    expect(en('ai_chat.slots.gpu')).toBe('Graphics card')
    expect(ru('ai_chat.status.thinking')).toBe('Думает...')
    expect(en('ai_chat.status.thinking')).toBe('Thinking...')
    expect(ru('ai_chat.compat.missing.gpu')).toBe(
      'Видеокарта не выбрана. Полную совместимость сборки пока нельзя подтвердить.',
    )
    expect(ru('ai_chat.agents.catalog.name')).toBe('Агент каталога')
    expect(ru('ai_chat.apply.codes.unauthorized_operation')).not.toContain('Попробуйте')
    expect(ru('ai_chat.apply.codes.changed_price')).not.toContain('Попробуйте')
    for (const code of [
      'malformed_proposal',
      'unauthorized_operation',
      'stale_proposal',
      'changed_draft',
      'changed_price',
      'unavailable_product',
      'invalid_category',
      'compatibility_failure',
      'budget_exceeded',
    ] as const) {
      expect(ru(`ai_chat.apply.codes.${code}`)).not.toContain('ai_chat.')
    }
  })
})

// Keeps the fixture helper referenced for future scroll defaults checks.
