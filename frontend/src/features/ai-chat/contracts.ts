import { z } from 'zod'
import {
  BUILDER_SLOTS,
  type ApplyMode,
  type Availability,
  type BuildChangeModel,
  type BuildChangeSetModel,
  type BuildProposalModel,
  type ChatResult,
  type CompatibilityDetail,
  type CompatibilityItem,
  type CompatibilityOverall,
  type CompatibilityReportModel,
  type ProductCardModel,
  type ProposedSlotModel,
  type RunDraftSnapshot,
  type Slot,
  type ValidationErrorCode,
} from './types'

/**
 * Zod contracts for untrusted AG-UI tool payloads and the AI REST endpoints.
 * Every value rendered by the chat comes through these schemas; a malformed
 * payload is dropped instead of being shown as invented data.
 */

const slotSchema = z.enum(BUILDER_SLOTS)

const moneySchema = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === 'number' ? value : Number(value)))
  .refine((value) => Number.isFinite(value) && value >= 0)

const availabilitySchema = z.enum(['in_stock', 'out_of_stock', 'unknown'])
const compatibilityOverallSchema = z.enum(['compatible', 'incompatible', 'unknown'])
const applyModeSchema = z.enum(['fill_empty', 'review_replacements', 'replace_all_with_confirmation'])
const operationSchema = z.enum(['add', 'replace', 'remove'])
const authorizedOperationSchema = z
  .enum(['general', 'review', 'new_build', 'modify_slots', 'rollback'])
  .catch('general')

const rawCharacteristicSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  data_type: z.string().default('string'),
  editor: z.string().nullish(),
  unit: z.string().nullish(),
  value: z.unknown().optional(),
  options: z
    .array(
      z.object({
        option_id: z.union([z.number(), z.string()]).nullish(),
        value: z.string().default(''),
        quantity: z.number().nullish(),
      }),
    )
    .nullish(),
  display_value: z.string().nullish(),
  show_in_short: z.boolean().nullish(),
  show_in_details: z.boolean().nullish(),
})

const rawProductSchema = z.object({
  product_id: z.number().int().positive(),
  slug: z.string().min(1),
  name: z.string().min(1),
  category_slug: z.string().min(1),
  category_name: z.string().nullish(),
  product_type_name: z.string().nullish(),
  manufacturer_name: z.string().nullish(),
  image_url: z.string(),
  price_rub: moneySchema,
  short_specs: z.array(z.string()).nullish(),
  is_active: z.boolean(),
  availability: availabilitySchema.catch('unknown'),
  stock_quantity: z.number().int().nullish(),
  product_url: z.string(),
  characteristics: z.array(rawCharacteristicSchema).nullish(),
})

function toProduct(raw: z.infer<typeof rawProductSchema>): ProductCardModel {
  const characteristics = (raw.characteristics ?? []).map((row) => ({
    code: row.code,
    name: row.name,
    dataType: row.data_type,
    editor: row.editor ?? null,
    unit: row.unit ?? null,
    value: row.value ?? null,
    options: (row.options ?? []).map((option) => ({
      optionId:
        typeof option.option_id === 'number'
          ? option.option_id
          : option.option_id != null && Number.isFinite(Number(option.option_id))
            ? Number(option.option_id)
            : null,
      value: option.value,
      quantity: option.quantity ?? 1,
    })),
    displayValue: row.display_value ?? '',
    showInShort: row.show_in_short ?? false,
    showInDetails: row.show_in_details ?? false,
  }))
  return {
    productId: raw.product_id,
    slug: raw.slug,
    name: raw.name,
    categorySlug: raw.category_slug,
    categoryName: raw.category_name ?? null,
    productTypeName: raw.product_type_name ?? null,
    manufacturerName: raw.manufacturer_name ?? null,
    imageUrl: raw.image_url,
    priceRub: raw.price_rub,
    shortSpecs: (raw.short_specs ?? []).filter((item) => typeof item === 'string' && item.trim()),
    isActive: raw.is_active,
    availability: raw.availability as Availability,
    stockQuantity: raw.stock_quantity ?? null,
    productUrl: raw.product_url,
    characteristics,
  }
}

const rawCompatDetailSchema = z.object({
  slot: z.string().nullish(),
  product_id: z.union([z.string(), z.number()]).nullish(),
  product_name: z.string().nullish(),
  code: z.string().nullish(),
  name: z.string().nullish(),
  unit: z.string().nullish(),
  display_value: z.string().nullish(),
})

const rawCompatItemSchema = z.object({
  check: z.string(),
  slot: z.string().nullish(),
  product_id: z.number().int().nullish(),
  product_name: z.string().nullish(),
  status: compatibilityOverallSchema,
  message: z.string().nullish(),
  code: z.string().nullish(),
  details: z.array(rawCompatDetailSchema).nullish(),
})

const rawCompatSchema = z.object({
  overall_status: compatibilityOverallSchema,
  items: z.array(rawCompatItemSchema).nullish(),
  checked_product_ids: z.array(z.number().int()).nullish(),
  checked: z.boolean().nullish(),
  complete: z.boolean().nullish(),
  missing_slots: z.array(slotSchema).nullish(),
  source: z.literal('backend').catch('backend'),
})

export function parseCompatibility(raw: unknown): CompatibilityReportModel | null {
  const parsed = rawCompatSchema.safeParse(raw)
  if (!parsed.success) return null
  const value = parsed.data
  const details = (entry: z.infer<typeof rawCompatDetailSchema>): CompatibilityDetail => ({
    slot: entry.slot ?? null,
    productId:
      entry.product_id === null || entry.product_id === undefined
        ? null
        : Number(entry.product_id),
    productName: entry.product_name ?? null,
    code: entry.code ?? null,
    name: entry.name ?? null,
    unit: entry.unit ?? null,
    displayValue: entry.display_value ?? null,
  })
  const items: CompatibilityItem[] = (value.items ?? []).map((item) => ({
    check: item.check,
    slot: item.slot ?? null,
    productId: item.product_id ?? null,
    productName: item.product_name ?? null,
    status: item.status as CompatibilityOverall,
    message: item.message ?? null,
    code: item.code ?? null,
    details: (item.details ?? []).map(details),
  }))
  const missingSlots = (value.missing_slots ?? []) as Slot[]
  const checked = value.checked ?? true
  return {
    overallStatus: value.overall_status as CompatibilityOverall,
    items,
    checkedProductIds: value.checked_product_ids ?? [],
    source: 'backend',
    checked,
    complete: value.complete ?? (checked && missingSlots.length === 0),
    missingSlots,
  }
}

const rawProposedSlotSchema = z.object({
  slot: slotSchema,
  product_id: z.number().int().nullish(),
  product: rawProductSchema.nullish(),
})

const errorCodeSchema = z
  .enum([
    'ok',
    'malformed_proposal',
    'unauthorized_operation',
    'stale_proposal',
    'changed_draft',
    'changed_price',
    'unavailable_product',
    'invalid_category',
    'compatibility_failure',
    'budget_exceeded',
    'proposal_expired',
  ])
  .catch('malformed_proposal')

const rawProposalSchema = z.object({
  proposal_id: z.string().min(1),
  title: z.string(),
  reason: z.string().default(''),
  items: z.array(rawProposedSlotSchema),
  missing_slots: z.array(slotSchema).nullish(),
  total_price_rub: moneySchema,
  compatibility: rawCompatSchema.nullish(),
  baseline_signature: z.string(),
  apply_mode: applyModeSchema,
  editing_build_id: z.number().int().nullish(),
  budget_max_rub: moneySchema.nullish(),
  operation: authorizedOperationSchema.optional(),
  allowed_slots: z.array(slotSchema).nullish(),
  removal_allowed: z.boolean().nullish(),
  draft_id: z.string().nullish(),
  draft_revision: z.number().int().nullish(),
})

const rawChangeSchema = z.object({
  slot: slotSchema,
  operation: operationSchema,
  old_product_id: z.number().int().nullish(),
  new_product_id: z.number().int().nullish(),
  old_product: rawProductSchema.nullish(),
  new_product: rawProductSchema.nullish(),
  reason: z.string().default(''),
})

const rawChangeSetSchema = z.object({
  proposal_id: z.string().min(1),
  title: z.string(),
  reason: z.string().default(''),
  baseline_signature: z.string(),
  changes: z.array(rawChangeSchema),
  total_before: moneySchema.nullish(),
  total_after: moneySchema.nullish(),
  compatibility: rawCompatSchema.nullish(),
  reversal_of: z.string().nullish(),
  apply_mode: applyModeSchema.default('review_replacements'),
  budget_max_rub: moneySchema.nullish(),
  outcome: z.enum(['changes', 'unchanged']).nullish(),
  unchanged_message: z.string().nullish(),
  operation: authorizedOperationSchema.optional(),
  allowed_slots: z.array(slotSchema).nullish(),
  removal_allowed: z.boolean().nullish(),
  draft_id: z.string().nullish(),
  draft_revision: z.number().int().nullish(),
})

const toolErrorSchema = z
  .object({ kind: z.string(), message: z.string() })
  .nullish()

export function parseBuildProposal(raw: unknown): BuildProposalModel | null {
  const parsed = rawProposalSchema.safeParse(raw)
  if (!parsed.success) return null
  const value = parsed.data
  const items: ProposedSlotModel[] = value.items.map((item) => ({
    slot: item.slot as Slot,
    productId: item.product_id ?? item.product?.product_id ?? null,
    product: item.product ? toProduct(item.product) : null,
  }))
  return {
    proposalId: value.proposal_id,
    title: value.title,
    reason: value.reason,
    items,
    missingSlots: (value.missing_slots ?? []) as Slot[],
    totalPriceRub: value.total_price_rub,
    compatibility: parseCompatibility(value.compatibility),
    baselineSignature: value.baseline_signature,
    applyMode: value.apply_mode as ApplyMode,
    editingBuildId: value.editing_build_id ?? null,
    budgetMaxRub: value.budget_max_rub ?? null,
    operation: value.operation ?? 'review',
    allowedSlots: (value.allowed_slots ?? []) as Slot[],
    removalAllowed: value.removal_allowed ?? false,
    draftId: value.draft_id ?? null,
    draftRevision: value.draft_revision ?? null,
  }
}

export function parseChangeSet(raw: unknown): BuildChangeSetModel | null {
  const parsed = rawChangeSetSchema.safeParse(raw)
  if (!parsed.success) return null
  const value = parsed.data
  const changes: BuildChangeModel[] = value.changes.map((change) => ({
    slot: change.slot as Slot,
    operation: change.operation,
    oldProductId: change.old_product_id ?? null,
    newProductId: change.new_product_id ?? null,
    oldProduct: change.old_product ? toProduct(change.old_product) : null,
    newProduct: change.new_product ? toProduct(change.new_product) : null,
    reason: change.reason,
  }))
  return {
    proposalId: value.proposal_id,
    title: value.title,
    reason: value.reason,
    baselineSignature: value.baseline_signature,
    changes,
    totalBefore: value.total_before ?? null,
    totalAfter: value.total_after ?? null,
    compatibility: parseCompatibility(value.compatibility),
    reversalOf: value.reversal_of ?? null,
    applyMode: value.apply_mode as ApplyMode,
    budgetMaxRub: value.budget_max_rub ?? null,
    outcome:
      value.outcome ?? (changes.length === 0 ? 'unchanged' : 'changes'),
    unchangedMessage: value.unchanged_message ?? null,
    operation: value.operation ?? 'review',
    allowedSlots: (value.allowed_slots ?? []) as Slot[],
    removalAllowed: value.removal_allowed ?? false,
    draftId: value.draft_id ?? null,
    draftRevision: value.draft_revision ?? null,
  }
}

const rawCatalogResultSchema = z.object({
  agent: z.literal('catalog').optional(),
  invoked: z.boolean().default(true),
  products: z.array(rawProductSchema).default([]),
  notes: z.array(z.string()).default([]),
  error: toolErrorSchema,
})

const rawBuilderResultSchema = z.object({
  agent: z.literal('builder').optional(),
  invoked: z.boolean().default(true),
  build_proposal: rawProposalSchema.nullish(),
  build_changeset: rawChangeSetSchema.nullish(),
  build_review: z.object({ compatibility: rawCompatSchema.nullish() }).nullish(),
  compatibility: rawCompatSchema.nullish(),
  unchanged: z.boolean().default(false),
  unchanged_message: z.string().nullish(),
  notes: z.array(z.string()).default([]),
  error: toolErrorSchema,
})

const rawValueResultSchema = z.object({
  agent: z.literal('value').optional(),
  invoked: z.boolean().default(true),
  product_comparison: z
    .object({ items: z.array(rawProductSchema).default([]) })
    .nullish(),
  notes: z.array(z.string()).default([]),
  error: toolErrorSchema,
})

export interface ParsedToolResult {
  failed: boolean
  /** Allowlisted backend failure kind (`ToolError.kind`) or null on success. */
  errorKind: string | null
  /** False when the backend rejected the delegation before invoking a specialist. */
  invoked: boolean
  results: ChatResult[]
}

function errorKindOf(error: { kind?: string | null } | null | undefined): string | null {
  const kind = error?.kind
  return typeof kind === 'string' && kind.length > 0 && kind.length <= 64 ? kind : null
}

/**
 * Maps a validated `TOOL_CALL_RESULT` payload of a delegation tool into typed
 * UI results. Only specialists actually invoked produce a result block or a
 * failed activity row.
 */
export function parseToolResult(toolName: string, content: string, baseId: string): ParsedToolResult {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    return { failed: true, errorKind: 'unknown', invoked: true, results: [] }
  }
  if (toolName === 'delegate_to_catalog') {
    const parsed = rawCatalogResultSchema.safeParse(raw)
    if (!parsed.success) return { failed: true, errorKind: 'unknown', invoked: true, results: [] }
    const failed = Boolean(parsed.data.error)
    const products = parsed.data.products.map(toProduct)
    return {
      failed,
      errorKind: errorKindOf(parsed.data.error),
      invoked: parsed.data.invoked,
      results: parsed.data.invoked && products.length ? [{ kind: 'products', id: baseId, products }] : [],
    }
  }
  if (toolName === 'delegate_to_builder') {
    const parsed = rawBuilderResultSchema.safeParse(raw)
    if (!parsed.success) return { failed: true, errorKind: 'unknown', invoked: true, results: [] }
    const value = parsed.data
    const failed = Boolean(value.error)
    const results: ChatResult[] = []
    if (!value.invoked) return { failed, errorKind: errorKindOf(value.error), invoked: false, results }
    const proposal = value.build_proposal ? parseBuildProposal(value.build_proposal) : null
    const changeset = value.build_changeset ? parseChangeSet(value.build_changeset) : null
    const reviewReport = value.build_review?.compatibility
      ? parseCompatibility(value.build_review.compatibility)
      : null
    const directReport = value.compatibility ? parseCompatibility(value.compatibility) : null
    if (value.unchanged) {
      const total = changeset?.totalAfter ?? changeset?.totalBefore ?? proposal?.totalPriceRub ?? null
      results.push({
        kind: 'unchanged',
        id: baseId,
        message: value.unchanged_message ?? changeset?.unchangedMessage ?? null,
        totalRub: total,
      })
    } else if (changeset && (changeset.changes.length === 0 || changeset.outcome === 'unchanged')) {
      // A non-null empty change set is never an actionable modification.
      results.push({
        kind: 'unchanged',
        id: baseId,
        message: changeset.unchangedMessage ?? null,
        totalRub: changeset.totalAfter ?? changeset.totalBefore,
      })
    } else if (proposal) results.push({ kind: 'build_proposal', id: baseId, proposal })
    else if (changeset) results.push({ kind: 'build_changeset', id: baseId, changeset })
    else if (reviewReport ?? directReport) {
      results.push({
        kind: 'compatibility_report',
        id: baseId,
        report: (reviewReport ?? directReport) as CompatibilityReportModel,
      })
    }
    return {
      failed,
      errorKind: errorKindOf(value.error),
      invoked: true,
      results,
    }
  }
  if (toolName === 'delegate_to_value') {
    const parsed = rawValueResultSchema.safeParse(raw)
    if (!parsed.success) return { failed: true, errorKind: 'unknown', invoked: true, results: [] }
    const failed = Boolean(parsed.data.error)
    const products = (parsed.data.product_comparison?.items ?? []).map(toProduct)
    return {
      failed,
      errorKind: errorKindOf(parsed.data.error),
      invoked: parsed.data.invoked,
      results: parsed.data.invoked && products.length ? [{ kind: 'products', id: baseId, products }] : [],
    }
  }
  return { failed: false, errorKind: null, invoked: true, results: [] }
}

/* ── Proposal validation REST contract ───────────────────────────────────── */

export interface ProposalValidationRequestModel {
  items: Array<{ slot: Slot; product_id: number }>
  baseline_signature?: string
  current_signature?: string
  proposal_id?: string
  expected_total_rub?: number
  /** Explicit customer maximum the proposal was built against, if any. */
  max_total_rub?: number
  run_id?: string
  draft_id?: string
  draft_revision?: number
  editing_build_id?: number | null
  operation?: string
  allowed_slots?: Slot[]
  removal_allowed?: boolean
}

const rawSlotsSchema = z.object({
  cpu: z.number().int().nullish(),
  mobo: z.number().int().nullish(),
  gpu: z.number().int().nullish(),
  ram: z.number().int().nullish(),
  storage: z.number().int().nullish(),
  psu: z.number().int().nullish(),
  case: z.number().int().nullish(),
  cooling: z.number().int().nullish(),
})

const rawValidationResponseSchema = z.object({
  valid: z.boolean(),
  code: errorCodeSchema.optional(),
  stage: z.string().optional(),
  affected_slots: z.array(slotSchema).nullish(),
  reasons: z.array(z.string()).default([]),
  slots: rawSlotsSchema,
  signature: z.string(),
  total_price_rub: moneySchema,
  compatibility: rawCompatSchema,
  products: z.array(rawProductSchema).default([]),
  product_details: z.array(rawProductSchema).default([]),
  stale: z.boolean().default(false),
  price_changed: z.boolean().default(false),
  confirmation_token: z.string().nullish(),
})

export interface ProposalValidationResponseModel {
  valid: boolean
  code?: ValidationErrorCode
  stage?: string
  affectedSlots?: Slot[]
  reasons: string[]
  slots: BuildValidationSlots
  signature: string
  totalPriceRub: number
  compatibility: CompatibilityReportModel
  products: ProductCardModel[]
  /** Complete validated records (with structured characteristics). */
  productDetails: ProductCardModel[]
  stale: boolean
  priceChanged: boolean
  /** Opaque server confirmation token of this exact validated snapshot. */
  confirmationToken?: string | null
}

export type BuildValidationSlots = Record<Slot, number | null>

export const proposalValidationResponseSchema = rawValidationResponseSchema.transform(
  (value): ProposalValidationResponseModel => {
    const slots = {} as BuildValidationSlots
    for (const slot of BUILDER_SLOTS) {
      slots[slot] = value.slots[slot] ?? null
    }
    const code =
      !value.valid && (!value.code || value.code === 'ok')
        ? 'malformed_proposal'
        : (value.code ?? 'ok')
    return {
      valid: value.valid,
      code,
      stage: value.stage ?? (value.valid ? 'ok' : 'request'),
      affectedSlots: (value.affected_slots ?? []) as Slot[],
      reasons: value.reasons,
      slots,
      signature: value.signature,
      totalPriceRub: value.total_price_rub,
      compatibility: parseCompatibility(value.compatibility) ?? {
        overallStatus: 'unknown',
        items: [],
        checkedProductIds: [],
        source: 'backend',
        checked: false,
        complete: false,
        missingSlots: [],
      },
      products: value.products.map(toProduct),
      productDetails: (value.product_details.length
        ? value.product_details
        : value.products
      ).map(toProduct),
      stale: value.stale,
      priceChanged: value.price_changed,
      confirmationToken: value.confirmation_token ?? null,
    }
  },
)

/** Raw draft snapshot from validated builder selections (ids only). */
export function emptyDraftSnapshot(): RunDraftSnapshot {
  const slots = {} as Record<Slot, number | null>
  for (const slot of BUILDER_SLOTS) slots[slot] = null
  return { slots, editing_build_id: null }
}

/* ── UI model snapshot schema (sessionStorage is untrusted input) ─────────── */

const productCardModelSchema = z.object({
  productId: z.number().int().positive(),
  slug: z.string().min(1),
  name: z.string().min(1),
  categorySlug: z.string(),
  categoryName: z.string().nullable(),
  productTypeName: z.string().nullable(),
  manufacturerName: z.string().nullable(),
  imageUrl: z.string(),
  priceRub: z.number(),
  shortSpecs: z.array(z.string()),
  isActive: z.boolean(),
  availability: availabilitySchema,
  stockQuantity: z.number().int().nullable(),
  productUrl: z.string(),
  characteristics: z
    .array(
      z.object({
        code: z.string(),
        name: z.string(),
        dataType: z.string(),
        editor: z.string().nullable().optional(),
        unit: z.string().nullable().optional(),
        value: z.unknown().optional(),
        options: z
          .array(
            z.object({
              optionId: z.number().nullable(),
              value: z.string(),
              quantity: z.number(),
            }),
          )
          .optional(),
        displayValue: z.string(),
        showInShort: z.boolean(),
        showInDetails: z.boolean(),
      }),
    )
    .optional(),
})

const compatibilityDetailModelSchema = z.object({
  slot: z.string().nullable(),
  productId: z.number().nullable(),
  productName: z.string().nullable(),
  code: z.string().nullable(),
  name: z.string().nullable(),
  unit: z.string().nullable(),
  displayValue: z.string().nullable(),
})

const compatibilityItemModelSchema = z.object({
  check: z.string(),
  slot: z.string().nullable(),
  productId: z.number().nullable(),
  productName: z.string().nullable(),
  status: compatibilityOverallSchema,
  message: z.string().nullable(),
  code: z.string().nullable().optional().transform((value) => value ?? null),
  details: z.array(compatibilityDetailModelSchema),
})

const compatibilityReportModelSchema = z.object({
  overallStatus: compatibilityOverallSchema,
  items: z.array(compatibilityItemModelSchema),
  checkedProductIds: z.array(z.number().int()),
  source: z.literal('backend'),
  checked: z.boolean().optional().transform((value) => value ?? true),
  complete: z.boolean().optional().transform((value) => value ?? false),
  missingSlots: z.array(slotSchema).optional().transform((value) => value ?? []),
})

const proposedSlotModelSchema = z
  .object({
    slot: slotSchema,
    productId: z.number().int().nullable().optional(),
    product: productCardModelSchema.nullable(),
  })
  .transform((item) => ({
    slot: item.slot,
    productId: item.productId ?? item.product?.productId ?? null,
    product: item.product,
  }))

const buildProposalModelSchema = z.object({
  proposalId: z.string(),
  title: z.string(),
  reason: z.string(),
  items: z.array(proposedSlotModelSchema),
  missingSlots: z.array(slotSchema),
  totalPriceRub: z.number(),
  compatibility: compatibilityReportModelSchema.nullable(),
  baselineSignature: z.string(),
  applyMode: applyModeSchema,
  editingBuildId: z.number().int().nullable(),
  budgetMaxRub: z.number().nullable().optional(),
  operation: authorizedOperationSchema.optional().transform((value) => value ?? 'review'),
  allowedSlots: z.array(slotSchema).optional().transform((value) => value ?? []),
  removalAllowed: z.boolean().optional().transform((value) => value ?? false),
  draftId: z.string().nullable().optional().transform((value) => value ?? null),
  draftRevision: z.number().int().nullable().optional().transform((value) => value ?? null),
})

const buildChangeModelSchema = z.object({
  slot: slotSchema,
  operation: operationSchema,
  oldProductId: z.number().int().nullable(),
  newProductId: z.number().int().nullable(),
  oldProduct: productCardModelSchema.nullable(),
  newProduct: productCardModelSchema.nullable(),
  reason: z.string(),
})

const buildChangeSetModelSchema = z.object({
  proposalId: z.string(),
  title: z.string(),
  reason: z.string(),
  baselineSignature: z.string(),
  changes: z.array(buildChangeModelSchema),
  totalBefore: z.number().nullable(),
  totalAfter: z.number().nullable(),
  compatibility: compatibilityReportModelSchema.nullable(),
  reversalOf: z.string().nullable(),
  applyMode: applyModeSchema,
  budgetMaxRub: z.number().nullable().optional(),
  outcome: z.enum(['changes', 'unchanged']).optional(),
  unchangedMessage: z.string().nullable().optional().transform((value) => value ?? null),
  operation: authorizedOperationSchema.optional().transform((value) => value ?? 'review'),
  allowedSlots: z.array(slotSchema).optional().transform((value) => value ?? []),
  removalAllowed: z.boolean().optional().transform((value) => value ?? false),
  draftId: z.string().nullable().optional().transform((value) => value ?? null),
  draftRevision: z.number().int().nullable().optional().transform((value) => value ?? null),
}).transform((value) => ({
  ...value,
  outcome: value.outcome ?? (value.changes.length === 0 ? 'unchanged' : 'changes'),
}))

export const chatResultSnapshotSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('products'), id: z.string(), products: z.array(productCardModelSchema) }),
  z.object({ kind: z.literal('build_proposal'), id: z.string(), proposal: buildProposalModelSchema }),
  z.object({ kind: z.literal('build_changeset'), id: z.string(), changeset: buildChangeSetModelSchema }),
  z.object({ kind: z.literal('compatibility_report'), id: z.string(), report: compatibilityReportModelSchema }),
  z.object({
    kind: z.literal('unchanged'),
    id: z.string(),
    message: z.string().nullable(),
    totalRub: z.number().nullable(),
  }),
])
