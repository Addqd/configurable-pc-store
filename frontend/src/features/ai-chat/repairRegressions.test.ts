import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CATALOG_CATEGORY_MAP,
  emptyBuilderSelections,
  selectionSignature,
  useBuilderStore,
} from '../../stores/builderStore'
import { useAccountStore } from '../../stores/accountStore'
import {
  applyTarget,
  configuratorProduct,
  slotsSignature,
  targetFromProposal,
  type ApplyDeps,
} from './applyProposal'
import {
  advanceReveal,
  createRevealBlocksCache,
  extendGraphemes,
  splitGraphemes,
  splitRevealBlocks,
  REVEAL_MAX_FRAME_SECONDS,
} from './streamingText'
import { SmoothScrollFollower } from './scrollFollower'
import { failureCategory, failureMessageKey } from './failureMessages'
import { parseToolResult } from './contracts'
import { clearUndoSnapshots, undoSnapshotCount } from './undoProposal'
import type { BuildProposalModel, ProductCardModel, Slot } from './types'
import type {
  ProposalValidationRequestModel,
  ProposalValidationResponseModel,
} from './contracts'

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

function card(
  id: number,
  slot: Slot,
  name: string,
  price: number,
): ProductCardModel {
  return {
    productId: id,
    slug: `p-${id}`,
    name,
    categorySlug: slot,
    categoryName: CATALOG_CATEGORY_MAP[slot],
    productTypeName: slot,
    manufacturerName: 'Brand',
    imageUrl: `/media/${id}.jpg`,
    priceRub: price,
    shortSpecs: [],
    isActive: true,
    availability: 'in_stock',
    stockQuantity: 5,
    productUrl: `/products/p-${id}`,
    characteristics: [],
  }
}

const BUILD = [
  card(1, 'cpu', 'CPU 1', 30000),
  card(2, 'mobo', 'Board 2', 15000),
  card(3, 'gpu', 'GPU 3', 40000),
  card(4, 'ram', 'RAM 4', 8000) as ProductCardModel,
  card(5, 'storage', 'SSD 5', 16990),
  card(7, 'psu', 'PSU 7', 12000),
  card(8, 'case', 'Case 8', 5000),
  card(9, 'cooling', 'Cooler 9', 4000),
]
const TOTAL = BUILD.reduce((sum, item) => sum + item.priceRub, 0)

function fullProposal(products = BUILD): BuildProposalModel {
  const selections = emptyBuilderSelections()
  return {
    proposalId: 'prp_full',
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

function responseWith(
  products: ProductCardModel[],
  overrides: Partial<ProposalValidationResponseModel> = {},
): ProposalValidationResponseModel {
  const slots = {} as Record<Slot, number | null>
  for (const slot of ALL_SLOTS) slots[slot] = null
  for (const product of products) slots[product.categorySlug as Slot] = product.productId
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
    confirmationToken: 'cnf_token_1',
    ...overrides,
  }
}

beforeEach(() => {
  sessionStorage.clear()
  clearUndoSnapshots()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ── Section 4: compatibility vs execution status ────────────────────────── */

describe('failure messages never turn an output failure into a compatibility verdict', () => {
  it('maps a builder schema error to an output-format failure', () => {
    expect(failureCategory('schema_error', 'builder')).toBe('outputFormat')
    expect(failureCategory('schema_error', 'builder')).not.toBe('compatibilityUnverified')
    expect(failureMessageKey('schema_error', 'builder')).toBe(
      'ai_chat.failure.outputFormat',
    )
  })

  it('reports a recovered output instead of a failure when a proposal survived', () => {
    expect(failureCategory('schema_error', 'builder', true)).toBe('recoveredOutput')
    expect(failureMessageKey('schema_error', 'builder', true)).toBe(
      'ai_chat.failure.recoveredOutput',
    )
    // A generic/empty kind is never a compatibility statement either.
    expect(failureCategory(undefined, 'builder')).toBe('unexpected')
    expect(failureCategory(null, 'catalog')).toBe('unexpected')
  })

  it('keeps the recovered proposal together with a schema error from the wire', () => {
    const content = JSON.stringify({
      agent: 'builder',
      invoked: true,
      status: 'partial',
      build_proposal: {
        proposal_id: 'p-1',
        title: 'Предложенная конфигурация',
        reason: 'Подбор',
        items: [],
        missing_slots: [],
        total_price_rub: 100,
        compatibility: null,
        baseline_signature: 'sig',
        apply_mode: 'fill_empty',
      },
      notes: [],
      error: { kind: 'schema_error', message: 'Некорректный формат данных' },
    })
    const parsed = parseToolResult('delegate_to_builder', content, 'base')
    expect(parsed.failed).toBe(true)
    expect(parsed.errorKind).toBe('schema_error')
    expect(parsed.results.length).toBeGreaterThan(0)
    expect(failureMessageKey(parsed.errorKind, 'builder', parsed.results.length > 0)).toBe(
      'ai_chat.failure.recoveredOutput',
    )
  })
})

/* ── Section 11: streaming text performance / frame-rate independence ────── */

describe('streaming reveal stays frame-rate independent and bounded', () => {
  function framesToReveal(target: number, dt: number, streaming: boolean): number {
    let shown = 0
    let frames = 0
    while (shown < target && frames < 100_000) {
      shown = advanceReveal(shown, target, dt, streaming)
      frames += 1
    }
    return frames
  }

  it('reveals the same wall-clock amount at 60 FPS and at 10 FPS', () => {
    const target = 2000
    const at60 = framesToReveal(target, 1 / 60, true) * (1 / 60)
    const at10 = framesToReveal(target, 1 / 10, true) * (1 / 10)
    // 10 FPS must not become progressively slower than 60 FPS.
    expect(at10).toBeLessThanOrEqual(at60 * 1.35)
    expect(at10).toBeGreaterThan(at60 * 0.5)
  })

  it('keeps progressing under an extreme slow device with a bounded step', () => {
    const step = advanceReveal(0, 5000, 0.2, true)
    expect(step).toBeGreaterThan(0)
    expect(step).toBeLessThan(600)
    // A hidden-tab pause never dumps the whole backlog at once.
    const paused = advanceReveal(0, 5000, 5, true)
    expect(paused).toBeLessThan(200)
    expect(advanceReveal(3, 8, 0.016, true)).toBe(8)
    expect(advanceReveal(8, 8, 0.016, true)).toBe(8)
    expect(advanceReveal(2, 50, 0, true)).toBe(2)
    expect(REVEAL_MAX_FRAME_SECONDS).toBeLessThan(0.2)
  })

  it('segments graphemes incrementally without changing the result', () => {
    const full = 'Привет 👋 мир\n\nВторой абзац'
    let cache = extendGraphemes(null, 'Привет ')
    cache = extendGraphemes(cache, 'Привет 👋 ми')
    cache = extendGraphemes(cache, full)
    expect(cache.graphemes).toEqual(splitGraphemes(full))
    // Repeated identical text is a cache hit (no re-segmentation).
    const same = extendGraphemes(cache, full)
    expect(same.graphemes).toBe(cache.graphemes)
  })

  it('produces identical reveal blocks with and without the incremental cache', () => {
    const cache = createRevealBlocksCache()
    const first = 'Первый абзац.\n\nВторой'
    const second = 'Первый абзац.\n\nВторой абзац растёт'
    const initial = splitRevealBlocks(first, true, cache)
    expect(initial.map((b) => b.key)).toEqual(['block-0', 'block-1'])
    const cached = splitRevealBlocks(second, true, cache)
    const plain = splitRevealBlocks(second, true)
    expect(cached.map((b) => ({ key: b.key, text: b.text, active: b.active }))).toEqual(
      plain.map((b) => ({ key: b.key, text: b.text, active: b.active })),
    )
    expect(cached[0]?.text).toBe('Первый абзац.')
    expect(cached[0]?.active).toBe(false)
    expect(cached[1]?.active).toBe(true)
  })
})

/* ── Section 13: scroll follower convergence ─────────────────────────────── */

describe('scroll follower converges and never oscillates on rounded positions', () => {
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
    return pending.length
  }

  function makeRoundedScroller(contentHeight: number, clientHeight: number) {
    const element = document.createElement('div')
    const state = { top: 0, contentHeight, clientHeight, writes: 0 }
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
        // Real browsers round scrollTop to device pixels.
        const max = Math.max(0, state.contentHeight - state.clientHeight)
        state.top = Math.round(Math.max(0, Math.min(max, value)))
        state.writes += 1
      },
    })
    return { element, state }
  }

  it('terminates within a bounded number of frames near the last pixels', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeRoundedScroller(1200, 200)
    follower.attach(element)
    follower.follow()
    // Content grows by a fractional amount so the destination is fractional.
    state.contentHeight = 1403.6
    follower.noteContentChanged()
    let guard = 0
    while (follower.isAnimating && guard < 600) {
      runFrame()
      guard += 1
    }
    expect(follower.isAnimating).toBe(false)
    expect(guard).toBeLessThan(120)
    const expected = Math.round(1403.6 - 200)
    expect(state.top).toBe(expected)
    // No further frames scheduled and position is stable.
    expect(runFrame()).toBe(0)
    expect(state.top).toBe(expected)
  })

  it('stops immediately on a manual upward scroll during a follow animation', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeRoundedScroller(1200, 200)
    follower.attach(element)
    follower.follow()
    state.contentHeight = 2200
    follower.noteContentChanged()
    runFrame()
    const moved = state.top
    expect(moved).toBeLessThan(2000)
    state.top = 400
    follower.handleScroll()
    expect(follower.isAnimating).toBe(false)
    expect(runFrame()).toBe(0)
    expect(state.top).toBe(400)
  })
})

/* ── Section 8/10: proposal lifecycle, price confirmation, spec refresh ──── */

describe('proposal apply binds confirmation to the validated price snapshot', () => {
  it('requires renewed approval when the price changes after the dialog was shown', async () => {
    const proposal = fullProposal()
    // Current authoritative price of the storage component.
    let storagePrice = 16990
    const validate: ApplyDeps['validate'] = vi.fn(
      async (request: ProposalValidationRequestModel) => {
        const products = request.items
          .map((item) => BUILD.find((candidate) => candidate.productId === item.product_id))
          .filter((item): item is ProductCardModel => Boolean(item))
          .map((item) =>
            item.productId === 5 ? { ...item, priceRub: storagePrice } : item,
          )
        const base = responseWith(products)
      if (
        request.expected_total_rub !== undefined &&
        Number(request.expected_total_rub) !== base.totalPriceRub
      ) {
        return {
          ...base,
          valid: false,
          code: 'changed_price' as const,
          priceChanged: true,
          reasons: ['price_changed'],
        }
      }
      return base
    })
    const confirmApplied = vi.fn(
      async (_request: {
        proposalId: string
        confirmationToken?: string | null
        draftId?: string | null
        draftRevision?: number | null
        signature?: string | null
      }) => ({ applied: true }),
    )

    // The initial configuration is applied at 16 990 ₽.
    const first = await applyTarget(targetFromProposal(proposal), {
      validate,
      requireConfirmation: true,
      confirmApplied,
    })
    expect(first.status).toBe('applied')
    expect(confirmApplied).toHaveBeenCalledTimes(1)

    // The customer removes the component and restores the proposal.
    useBuilderStore.getState().removeProduct('storage')
    const restoreTarget = {
      ...targetFromProposal(proposal),
      baselineSignature: selectionSignature(useBuilderStore.getState().selections),
      stale: false,
      restore: true,
      // Restorations confirm the fresh total in the dialog instead of sending a
      // stale expected amount (same shape as buildRestoreTarget).
      totalPriceRub: null,
      expectedTotalRub: TOTAL,
    }

    // The confirmation dialog displays the refreshed price 17 490 ₽.
    storagePrice = 17490
    const pending = await applyTarget(restoreTarget, {
      validate,
      requireConfirmation: true,
      confirmApplied,
    })
    expect(pending.status).toBe('needs_confirmation')
    if (pending.status !== 'needs_confirmation') throw new Error('expected confirmation')
    expect(pending.updatedTotalRub).toBe(TOTAL - 16990 + 17490)
    expect(pending.target.confirmedTotalRub).toBe(TOTAL - 16990 + 17490)
    expect(undoSnapshotCount()).toBe(1)

    // The price moves again to 17 990 ₽ before the customer confirms 17 490 ₽.
    storagePrice = 17990
    const moved = await applyTarget(pending.target, {
      validate,
      requireConfirmation: true,
      confirmApplied,
    })
    expect(moved.status).toBe('needs_confirmation')
    if (moved.status !== 'needs_confirmation') throw new Error('expected confirmation')
    expect(moved.updatedTotalRub).toBe(TOTAL - 16990 + 17990)
    // Nothing was applied and the registry was not notified yet.
    expect(undoSnapshotCount()).toBe(1)
    expect(confirmApplied).toHaveBeenCalledTimes(1)
    expect(useBuilderStore.getState().selections.storage).toBeNull()

    // Approving the newly shown amount applies exactly once.
    const applied = await applyTarget(moved.target, {
      validate,
      requireConfirmation: false,
      confirmApplied,
    })
    expect(applied.status).toBe('applied')
    expect(useBuilderStore.getState().selections.storage?.price).toBe(17990)
    expect(undoSnapshotCount()).toBe(2)
    expect(confirmApplied).toHaveBeenCalledTimes(2)
    const report = (confirmApplied.mock.calls[1]?.[0] ?? {}) as {
      proposalId: string
      confirmationToken?: string | null
    }
    expect(report.proposalId).toBe('prp_full')
    expect(report.confirmationToken).toBe('cnf_token_1')
  })

  it('refreshes authoritative specifications of a matching product id', async () => {
    const proposal = fullProposal()
    const baseValidate = vi.fn(async () => responseWith(BUILD))
    await applyTarget(targetFromProposal(proposal), {
      validate: baseValidate,
      requireConfirmation: true,
    })
    expect(useBuilderStore.getState().selections.cpu?.characteristics ?? []).toEqual([])

    // The draft is cleared and a conflicting storage component is present; a
    // restoration re-validates the CPU with fresh authoritative characteristics.
    useBuilderStore.getState().removeProduct('storage')
    const refreshedCpu: ProductCardModel = {
      ...BUILD[0]!,
      priceRub: 31500,
      shortSpecs: ['8 ядер'],
      characteristics: [
        {
          code: 'socket',
          name: 'Сокет',
          dataType: 'string',
          editor: null,
          unit: null,
          value: 'AM5',
          options: [],
          displayValue: 'AM5',
          showInShort: true,
          showInDetails: true,
        },
      ],
    }
    const refreshed = BUILD.map((item) =>
      item.productId === refreshedCpu.productId ? refreshedCpu : item,
    )
    const validate = vi.fn(async () => responseWith(refreshed))
    const restored = await applyTarget(
      {
        ...targetFromProposal(proposal),
        baselineSignature: selectionSignature(useBuilderStore.getState().selections),
        stale: false,
        restore: true,
        expectedTotalRub: TOTAL,
      },
      { validate, requireConfirmation: true },
    )
    expect(restored.status).toBe('needs_confirmation')
    if (restored.status !== 'needs_confirmation') throw new Error('expected confirmation')
    expect(restored.updatedTotalRub).toBe(TOTAL + 1500)
    const applied = await applyTarget(restored.target, {
      validate,
      requireConfirmation: false,
    })
    expect(applied.status).toBe('applied')
    const cpu = useBuilderStore.getState().selections.cpu
    expect(cpu?.price).toBe(31500)
    expect(cpu?.characteristics?.[0]?.code).toBe('socket')
    // Unrelated user selection (RAM) is preserved.
    expect(useBuilderStore.getState().selections.ram?.id).toBe(4)
  })

  it('names validated products for a restoration confirmation', async () => {
    const proposal = fullProposal()
    const validate = vi.fn(async () => responseWith(BUILD))
    await applyTarget(targetFromProposal(proposal), {
      validate,
      requireConfirmation: true,
    })
    // Replace the storage with a different product, then restore the proposal.
    useBuilderStore.getState().setProduct(
      'storage',
      configuratorProduct('storage', card(6, 'storage', 'SSD 6', 15000))!,
    )
    const validateRestore = vi.fn(async () =>
      responseWith(
        BUILD.map((item) =>
          item.productId === 5 ? { ...item, name: 'Samsung 990 PRO 1 ТБ' } : item,
        ),
      ),
    )
    const restoreTarget = {
      ...targetFromProposal(proposal),
      baselineSignature: selectionSignature(useBuilderStore.getState().selections),
      stale: false,
      restore: true,
      expectedTotalRub: TOTAL,
    }
    const outcome = await applyTarget(restoreTarget, {
      validate: validateRestore,
      requireConfirmation: true,
    })
    expect(outcome.status).toBe('needs_confirmation')
    if (outcome.status !== 'needs_confirmation') throw new Error('expected confirmation')
    // The validated name is available even without a proposal product card.
    expect(outcome.productNames?.[5]).toBe('Samsung 990 PRO 1 ТБ')
  })
})
