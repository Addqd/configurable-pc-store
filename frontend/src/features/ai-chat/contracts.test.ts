import { describe, expect, it } from 'vitest'
import {
  parseChangeSet,
  parseCompatibility,
  parseBuildProposal,
  parseToolResult,
  proposalValidationResponseSchema,
} from './contracts'

const rawProduct = {
  product_id: 7,
  slug: 'gpu-7',
  name: 'GPU 7',
  category_slug: 'gpu',
  category_name: 'Видеокарта',
  product_type_name: 'Видеокарта',
  manufacturer_name: 'Brand',
  image_url: '/media/gpu-7.jpg',
  price_rub: '50000.00',
  short_specs: ['8 ГБ', 'GDDR6'],
  is_active: true,
  availability: 'in_stock',
  stock_quantity: 2,
  product_url: '/products/gpu-7',
}

const rawCompat = {
  overall_status: 'unknown',
  items: [
    {
      check: 'slot_cpu',
      slot: 'cpu',
      product_id: 1,
      product_name: 'CPU',
      status: 'compatible',
      message: 'ok',
      details: [
        {
          slot: 'cpu',
          product_id: '1',
          product_name: 'CPU',
          code: 'socket',
          name: 'Сокет',
          unit: null,
          display_value: 'AM5',
        },
      ],
    },
  ],
  checked_product_ids: [1],
  source: 'backend',
}

const rawProposal = {
  proposal_id: 'p-1',
  title: 'Предложенная конфигурация',
  reason: 'r',
  items: [
    { slot: 'cpu', product: rawProduct },
    { slot: 'gpu', product: null },
  ],
  missing_slots: ['gpu'],
  total_price_rub: '50000.00',
  compatibility: rawCompat,
  baseline_signature: 'cpu:-|mobo:-|gpu:-|ram:-|storage:-|psu:-|case:-|cooling:-',
  apply_mode: 'fill_empty',
  editing_build_id: null,
}

describe('AI chat contracts', () => {
  it('normalizes real product payloads and rejects fabricated shapes', () => {
    const parsed = parseToolResult(
      'delegate_to_catalog',
      JSON.stringify({ agent: 'catalog', products: [rawProduct], notes: [] }),
      'id-1',
    )
    expect(parsed.failed).toBe(false)
    expect(parsed.invoked).toBe(true)
    expect(parsed.results).toEqual([
      {
        kind: 'products',
        id: 'id-1',
        products: [
          expect.objectContaining({
            productId: 7,
            priceRub: 50000,
            imageUrl: '/media/gpu-7.jpg',
            productUrl: '/products/gpu-7',
            availability: 'in_stock',
          }),
        ],
      },
    ])
    const invalid = parseToolResult('delegate_to_catalog', 'not json', 'id-2')
    expect(invalid).toEqual({
      failed: true,
      errorKind: 'unknown',
      invoked: true,
      results: [],
    })
    const missingFields = parseToolResult('delegate_to_catalog', JSON.stringify({ products: [{ id: 1 }] }), 'id-3')
    expect(missingFields.failed).toBe(true)
    expect(missingFields.invoked).toBe(true)
  })

  it('parses build proposals and change sets from backend payloads', () => {
    const proposal = parseBuildProposal(rawProposal)
    expect(proposal?.proposalId).toBe('p-1')
    expect(proposal?.totalPriceRub).toBe(50000)
    expect(proposal?.items[0].slot).toBe('cpu')
    expect(proposal?.compatibility?.source).toBe('backend')
    expect(proposal?.compatibility?.overallStatus).toBe('unknown')
    expect(parseBuildProposal({ ...rawProposal, apply_mode: 'invalid' })).toBeNull()

    const changeset = parseChangeSet({
      proposal_id: 'c-1',
      title: 'Изменения',
      reason: 'r',
      baseline_signature: 'sig',
      changes: [
        {
          slot: 'gpu',
          operation: 'replace',
          old_product_id: 1,
          new_product_id: 7,
          old_product: null,
          new_product: rawProduct,
          reason: '',
        },
      ],
      total_before: '1.00',
      total_after: null,
      compatibility: null,
      reversal_of: null,
      apply_mode: 'review_replacements',
    })
    expect(changeset?.changes[0].newProduct?.productId).toBe(7)
    expect(changeset?.totalAfter).toBeNull()
  })

  it('parses builder review compatibility and typed errors', () => {
    const review = parseToolResult(
      'delegate_to_builder',
      JSON.stringify({
        agent: 'builder',
        build_review: { compatibility: rawCompat },
        notes: [],
        error: null,
      }),
      'id-r',
    )
    expect(review.failed).toBe(false)
    expect(review.results[0].kind).toBe('compatibility_report')
    const failed = parseToolResult(
      'delegate_to_builder',
      JSON.stringify({ agent: 'builder', error: { kind: 'unauthorized', message: 'no' }, notes: [] }),
      'id-e',
    )
    expect(failed.failed).toBe(true)
    expect(failed.results).toEqual([])
  })

  it('never maps non-delegation tools to structured results', () => {
    expect(parseToolResult('get_store_info', JSON.stringify({ facts: [] }), 'id-s')).toEqual({
      failed: false,
      errorKind: null,
      invoked: true,
      results: [],
    })
  })

  it('validates the proposal validation response strictly', () => {
    const parsed = proposalValidationResponseSchema.parse({
      valid: true,
      reasons: [],
      slots: { cpu: 1, mobo: null, gpu: null, ram: null, storage: null, psu: null, case: null, cooling: null },
      signature: 'sig',
      total_price_rub: '10000.00',
      compatibility: { ...rawCompat, overall_status: 'compatible' },
      products: [rawProduct],
      stale: false,
      price_changed: false,
    })
    expect(parsed.valid).toBe(true)
    expect(parsed.totalPriceRub).toBe(10000)
    expect(parsed.products[0].productId).toBe(7)
    expect(parsed.slots.cpu).toBe(1)
    expect(parsed.slots.cooling).toBeNull()
  })

  it('compatibility requires the backend source and preserves unknown', () => {
    expect(parseCompatibility({ ...rawCompat, overall_status: 'unknown' })?.overallStatus).toBe('unknown')
    expect(parseCompatibility({ ...rawCompat, overall_status: 'trust_me' })).toBeNull()
  })
})
