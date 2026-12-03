import { beforeEach, describe, expect, it } from 'vitest'
import { getProductsForCategory } from '../test-api'
import type { Product } from '../data/product'
import { useBuilderStore, emptyBuilderSelections, countSelected, calculateBuilderPrice, estimateComponentPower } from './builderStore'

beforeEach(() => useBuilderStore.getState().startNewBuild())

/** Replace one structured characteristic on a fixture product. */
const withCharacteristic = (product: Product, code: string, value: unknown): Product => ({
  ...product,
  characteristics: [
    ...(product.characteristics ?? []).filter((item) => item.code !== code),
    { code, name: code, dataType: 'number', value, displayValue: String(value), showInShort: false, showInDetails: false },
  ],
})

const withoutCharacteristic = (product: Product, code: string): Product => ({
  ...product,
  characteristics: (product.characteristics ?? []).filter((item) => item.code !== code),
})

describe('verification attempts', () => {
  it('identifies every attempt separately and refuses stale or settled results', () => {
    const first = useBuilderStore.getState().startVerification('cpu:1')
    expect(useBuilderStore.getState().verification).toMatchObject({ requestId: first, signature: 'cpu:1', phase: 'checking' })

    // Resetting verification must not revive an attempt with the same signature.
    useBuilderStore.getState().startNewBuild()
    const second = useBuilderStore.getState().startVerification('cpu:1')
    expect(second).not.toBe(first)

    expect(useBuilderStore.getState().settleVerification(first, 'cpu:1', 'compatible', [])).toBe(false)
    expect(useBuilderStore.getState().verification?.phase).toBe('checking')

    expect(useBuilderStore.getState().settleVerification(second, 'cpu:1', 'compatible', [])).toBe(true)
    expect(useBuilderStore.getState().verification).toMatchObject({ requestId: second, phase: 'compatible' })

    // Only the pending phase can be settled once.
    expect(useBuilderStore.getState().settleVerification(second, 'cpu:1', 'incompatible', [])).toBe(false)
  })
})

describe('temporary builder draft', () => {
  it('selects, replaces and removes products and totals current prices', () => {
    const [first, second] = getProductsForCategory('cpu')
    useBuilderStore.getState().setProduct('cpu', first)
    expect(countSelected(useBuilderStore.getState().selections)).toBe(1)
    useBuilderStore.getState().setProduct('cpu', second)
    expect(calculateBuilderPrice(useBuilderStore.getState().selections)).toBe(second.price)
    useBuilderStore.getState().removeProduct('cpu')
    expect(countSelected(useBuilderStore.getState().selections)).toBe(0)
  })
  it('rejects assigning a product to the wrong slot', () => {
    useBuilderStore.getState().setProduct('cpu', getProductsForCategory('gpu')[0])
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
  })
  it('estimates power only from declared structured characteristics', () => {
    const parts = emptyBuilderSelections()
    const cpu = getProductsForCategory('cpu')[0]
    const gpu = getProductsForCategory('gpu')[0]

    // A single component is not a power budget.
    parts.cpu = cpu
    expect(estimateComponentPower(parts)).toBeNull()

    // Both declared values are summed: 65 W TDP + 245 W board power.
    parts.gpu = gpu
    expect(estimateComponentPower(parts)).toBe(310)
  })
  it('never fabricates power from display strings or wrong data types', () => {
    const parts = emptyBuilderSelections()
    const cpu = getProductsForCategory('cpu')[0]
    parts.cpu = { ...cpu, specs: ['TDP 250W'] }
    parts.gpu = { ...getProductsForCategory('gpu')[0], specs: ['TGP 500W'] }
    // Display text is not structured evidence.
    expect(estimateComponentPower(parts)).toBe(310)

    parts.cpu = withoutCharacteristic(cpu, 'thermal_design_power_w')
    expect(estimateComponentPower(parts)).toBeNull()

    parts.cpu = withCharacteristic(cpu, 'thermal_design_power_w', '65')
    expect(estimateComponentPower(parts)).toBeNull()
  })
})

describe('#8 draft persistence', () => {
  const storageKey = 'pc-builder-draft'

  /** Writes a stored draft the way `persist` does and rehydrates it. */
  async function restoreStoredDraft(stored: unknown) {
    sessionStorage.setItem(storageKey, JSON.stringify(stored))
    await useBuilderStore.persist.rehydrate()
    return useBuilderStore.getState()
  }

  it('restores the configuration and always starts unverified', async () => {
    const cpu = getProductsForCategory('cpu')[0]
    const state = await restoreStoredDraft({
      state: { selections: { ...emptyBuilderSelections(), cpu }, editingBuildId: 4, draftOwnerAccountId: null },
      version: 1,
    })
    expect(state.selections.cpu?.id).toBe(cpu.id)
    expect(state.editingBuildId).toBe(4)
    // A restored configuration is never presented as checked.
    expect(state.verification).toBeNull()
  })

  it('keeps the persisted owner so another account can be detected', async () => {
    const cpu = getProductsForCategory('cpu')[0]
    const state = await restoreStoredDraft({
      state: { selections: { ...emptyBuilderSelections(), cpu }, editingBuildId: null, draftOwnerAccountId: '7' },
      version: 1,
    })
    expect(state.draftOwnerAccountId).toBe('7')
    // A different account clears it; the same one keeps it.
    useBuilderStore.getState().startNewBuild()
    expect(countSelected(useBuilderStore.getState().selections)).toBe(0)
    expect(useBuilderStore.getState().draftOwnerAccountId).toBeNull()
  })

  it('lets a guest draft be claimed by the account that signs in', () => {
    useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[0])
    expect(useBuilderStore.getState().draftOwnerAccountId).toBeNull()
    useBuilderStore.getState().claimDraft('42')
    expect(useBuilderStore.getState().draftOwnerAccountId).toBe('42')
    // Claiming again with the same owner is a no-op, never a reset.
    useBuilderStore.getState().claimDraft('42')
    expect(countSelected(useBuilderStore.getState().selections)).toBe(1)
  })

  it('survives corrupt storage instead of breaking the configurator', async () => {
    sessionStorage.setItem(storageKey, '{not json')
    await useBuilderStore.persist.rehydrate()
    expect(countSelected(useBuilderStore.getState().selections)).toBe(0)
    expect(useBuilderStore.getState().editingBuildId).toBeNull()
  })

  it('drops a draft written by an older version', async () => {
    const cpu = getProductsForCategory('cpu')[0]
    const state = await restoreStoredDraft({
      state: { selections: { ...emptyBuilderSelections(), cpu }, editingBuildId: 9, draftOwnerAccountId: null },
      version: 0,
    })
    expect(countSelected(state.selections)).toBe(0)
    expect(state.editingBuildId).toBeNull()
  })
})