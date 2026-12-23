import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { FiChevronDown, FiChevronUp, FiMessageCircle, FiPackage, FiPlus, FiSave, FiSliders } from 'react-icons/fi'
import {
  useCreateProductFullApiV1AdminProductsFullPost,
  useGetCharacteristicDefinitionsApiV1AdminCategoriesCategoryIdCharacteristicsGet,
  useGetFilterOptionsApiV1ProductsFiltersGet,
  useGetProductApiV1AdminProductsProductIdGet,
  useGetProductOptionsApiV1AdminProductOptionsGet,
  useUpdateProductFullApiV1AdminProductsProductIdFullPut,
} from '../../api/generated/client'
import type { AdminProductCreate, AdminProductDetailOut } from '../../api/generated/model'
import { ApiError } from '../../api/transport'
import { activeLocale, adminErrorText } from '../../admin/params'
import { invalidateAfterProductChange } from '../../admin/queryInvalidation'
import { notifications } from '../../lib/notifications'
import { currentSessionIdentity, isCurrentSession } from '../../stores/accountStore'
import { AdminLayout } from '../../components/admin/AdminLayout'
import { AdminTabs, type AdminTab } from '../../components/admin/AdminTabs'
import { adminTabId, adminTabPanelId } from '../../components/admin/adminTabIds'
import { AdminAlert, AdminError } from '../../components/admin/AdminFeedback'
import { AdminProductFormSkeleton } from '../../components/skeletons/AdminSkeletons'
import { SkeletonRegion } from '../../components/skeletons/SkeletonRegion'
import { Skeleton } from '../../components/ui/skeleton'
import { DeleteConfirmationModal } from '../../components/admin/DeleteConfirmationModal'
import { AdminDialog } from '../../components/admin/AdminDialog'
import { useDialogTitleId } from '../../components/admin/useDialogTitleId'
import { ProductGalleryEditor, type GalleryItem } from '../../components/admin/ProductGalleryEditor'
import { ProductReviewsPanel } from '../../components/admin/ProductReviewsPanel'
import {
  FloatingControl, SelectField, TextField, TextareaField, floatingInputClass,
} from '../../components/admin/AdminFields'
import { Select } from '../../components/ui/select'
import {
  adminCard, adminPrimaryButton, adminSecondaryButton,
} from '../../components/admin/adminStyles'
import {
  type CharacteristicDraft,
  type NumericLimitsInput,
  type StoredCharacteristic,
  MAX_QUANTITY,
  buildCharacteristicPayload,
  draftFromStored,
  emptyDraft,
  isDraftEmpty,
  orphanCodes,
} from '../../admin/characteristicDrafts'
import { CharacteristicFieldEditor } from '../../components/admin/CharacteristicEditor'
import { translateCharacteristicLabel } from '../../i18n/characteristics'
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard'

const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const TABS_ID = 'product-tabs'

interface ProductFormState {
  name: string
  stock: string
  isActive: boolean
  description: string
  categoryId: string
  productTypeId: string
  manufacturerId: string
  color: string
  /** One editor draft per category-scoped characteristic `code`. */
  characteristics: Record<string, CharacteristicDraft>
}

/**
 * Price draft. `value` is the canonical decimal the draft represents, kept
 * independently of `text`/`locale` so switching UI language cannot change the
 * intended amount.
 */
interface PriceDraft {
  locale: string
  text: string
  value: string
}

const EMPTY_FORM: ProductFormState = {
  name: '', stock: '0', isActive: true, description: '',
  categoryId: '', productTypeId: '', manufacturerId: '', color: '', characteristics: {},
}

let galleryKey = 0
const nextGalleryKey = () => `gallery-${++galleryKey}`

/** Renders a canonical decimal amount with the active language's separators. */
function formatPriceInput(value: string): string {
  if (!value.trim()) return value
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return value
  return new Intl.NumberFormat(activeLocale(), { maximumFractionDigits: 2 }).format(parsed)
}

/** Thousands grouping allowed in the integer part of the RU/EN price draft. */
const RU_INTEGER_PATTERN = /^(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)$/
const EN_INTEGER_PATTERN = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/
const RU_GROUP_SEPARATORS = /[ \u00a0\u202f]/g
const FRACTION_PATTERN = /^\d+$/
/** The price is stored with two decimals, so more precision cannot be represented. */
const MAX_FRACTION_DIGITS = 2

/** Reason a price draft cannot be submitted. */
type PriceIssue = 'format' | 'precision'

/**
 * Classifies a price draft against the active locale.
 *
 * The active language defines exactly one decimal separator (`,` in RU, `.` in
 * EN) and one optional thousands separator (` ` in RU, `,` in EN), each valid
 * only in its own position. Any other combination — for example `0,50` typed in
 * EN or `1.234,56` typed in RU — is a `format` issue, while a well-formed amount
 * with more than two fractional digits (`0,001`) is a `precision` issue.
 */
function priceInputIssue(text: string, locale: string): PriceIssue | null {
  const raw = text.trim()
  if (!raw) return null
  const english = locale.startsWith('en')
  const parts = raw.split(english ? '.' : ',')
  if (parts.length > 2) return 'format'
  const [integer = '', fraction] = parts
  if (!(english ? EN_INTEGER_PATTERN : RU_INTEGER_PATTERN).test(integer)) return 'format'
  if (fraction === undefined) return null
  if (!FRACTION_PATTERN.test(fraction)) return 'format'
  return fraction.length > MAX_FRACTION_DIGITS ? 'precision' : null
}

/**
 * Locale-aware price parsing that never reinterprets a separator and never
 * silently rounds: an input the backend cannot store exactly is rejected.
 *
 * @returns the canonical decimal string (`.` as the decimal separator) or null.
 */
function parsePriceInput(text: string, locale: string): string | null {
  if (priceInputIssue(text, locale) !== null) return null
  const english = locale.startsWith('en')
  const [integer = '', fraction] = text.trim().split(english ? '.' : ',')
  const digits = english ? integer.replace(/,/g, '') : integer.replace(RU_GROUP_SEPARATORS, '')
  const canonical = fraction === undefined ? digits : `${digits}.${fraction}`
  return Number.isFinite(Number(canonical)) ? canonical : null
}

function priceDraftFromText(text: string, locale: string): PriceDraft {
  return { locale, text, value: parsePriceInput(text, locale) ?? '' }
}

function formFromProduct(product: AdminProductDetailOut): ProductFormState {
  return {
    name: product.name,
    stock: String(product.stock_quantity),
    isActive: product.is_active,
    description: product.description,
    categoryId: String(product.category.id),
    productTypeId: String(product.product_type.id),
    manufacturerId: String(product.manufacturer.id),
    color: product.color ?? '',
    characteristics: draftsFrom(product),
  }
}

/**
 * Values the API currently stores, keyed by characteristic code.
 *
 * The snapshot keeps everything the detail response confirms: data type, option
 * ids, quantities, the original dictionary wording, the structured value and the
 * rendered display string. Numeric text and the three GPU measurements are
 * reconstructed from it, so a category transition back to the original category
 * restores them without another request.
 */
function storedCharacteristicsOf(
  product: AdminProductDetailOut,
): Record<string, StoredCharacteristic> {
  return Object.fromEntries(
    (product.characteristics ?? []).map((row) => [
      row.code,
      {
        options: (row.options ?? []).map((option) => ({
          optionId: option.option_id,
          quantity: option.quantity ?? 1,
          value: option.value,
        })),
        dataType: row.data_type,
        value: row.value,
        displayValue: row.display_value,
      },
    ]),
  )
}

/** Editable drafts of the values the API currently stores. */
function draftsFrom(product: AdminProductDetailOut): Record<string, CharacteristicDraft> {
  const stored = storedCharacteristicsOf(product)
  const drafts: Record<string, CharacteristicDraft> = {}
  for (const row of product.characteristics ?? []) {
    // The detail response declares the editor and the data type of every stored
    // value, and the snapshot carries its structured value, so hydration never
    // depends on the definitions request.
    drafts[row.code] = draftFromStored(
      { editor: row.editor, data_type: row.data_type },
      stored[row.code],
    )
  }
  return drafts
}

/**
 * One target position of the unified gallery save (#2).
 *
 * `existing` keeps a stored photograph by id, `new` references one of the repeated
 * `files` parts by its zero-based index. The array order is the cover order, so no
 * additional reorder request is ever sent.
 */
interface DesiredGalleryEntry {
  kind: 'existing' | 'new'
  image_id?: number
  upload_index?: number
  alt_text?: string | null
}

/** JSON part of the multipart save (see `FullProductCreate/UpdateMetadata`). */
interface FullProductMetadata {
  expected_updated_at?: string
  product: AdminProductCreate & { remove_characteristics?: string[] }
  gallery: DesiredGalleryEntry[]
}

/**
 * Contribution of one characteristic draft to the unsaved-changes comparison.
 *
 * `edited` is deliberately excluded: an edit that was fully reverted must compare
 * equal to the original again, and the flag would keep it looking dirty forever.
 */
function characteristicSignature(draft: CharacteristicDraft | undefined): string {
  if (draft === undefined) return '-'
  const quantities = Object.keys(draft.quantities)
    .map(Number)
    .sort((left, right) => left - right)
    .map((id) => [id, draft.quantities[id]])
  return JSON.stringify({
    selected: draft.selected,
    quantities,
    dimensions: draft.dimensions,
    numeric: draft.numericText.trim(),
  })
}

/**
 * Normalised signature of everything the form can submit (#3).
 *
 * Built from the same primitives for a live draft and for a server-confirmed
 * baseline, so “changed and reverted” compares equal instead of staying dirty.
 * The price uses its canonical decimal value; an unparseable draft is represented
 * by its raw text, which is exactly what makes it unsaved.
 */
function draftSignature(input: {
  form: ProductFormState
  price: PriceDraft
  gallery: readonly GalleryItem[]
  removableCodes: readonly string[]
}): string {
  const { form, price, gallery, removableCodes } = input
  const codes = Object.keys(form.characteristics).sort()
  return JSON.stringify({
    name: form.name.trim(),
    stock: form.stock.trim(),
    isActive: form.isActive,
    description: form.description,
    categoryId: form.categoryId,
    productTypeId: form.productTypeId,
    manufacturerId: form.manufacturerId,
    color: form.color,
    price: price.value === '' ? `raw:${price.text.trim()}` : price.value,
    characteristics: codes.map((code) => [code, characteristicSignature(form.characteristics[code])]),
    removals: [...removableCodes].sort(),
    gallery: gallery.map((item) => item.id !== undefined
      ? `id:${item.id}:${item.altText ?? ''}`
      : `new:${item.key}:${item.altText ?? ''}`),
  })
}

export function AdminProductFormPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { productId } = useParams<{ productId: string }>()
  const queryClient = useQueryClient()

  const numericId = productId ? Number(productId) : 0
  const validId = Number.isSafeInteger(numericId) && numericId > 0
  const isEdit = productId !== undefined
  const tab = isEdit && searchParams.get('tab') === 'reviews' ? 'reviews' : 'product'
  const focusReviewId = (() => {
    const raw = Number(searchParams.get('focus_review_id'))
    return Number.isSafeInteger(raw) && raw > 0 ? raw : undefined
  })()

  const detail = useGetProductApiV1AdminProductsProductIdGet(numericId, {
    query: { enabled: isEdit && validId, retry: false },
  })
  const options = useGetProductOptionsApiV1AdminProductOptionsGet()
  const filterOptions = useGetFilterOptionsApiV1ProductsFiltersGet()

  const [form, setForm] = useState<ProductFormState>(EMPTY_FORM)
  /**
   * Values the API currently stores, keyed by characteristic code.
   *
   * Kept apart from the editable drafts because the two answer different
   * questions: a draft says what the administrator wants the value to be, while
   * this map says whether the product already has a row that clearing the field
   * has to delete explicitly.
   */
  const [storedCharacteristics, setStoredCharacteristics] = useState<Record<string, StoredCharacteristic>>({})
  const [price, setPrice] = useState<PriceDraft>({ locale: activeLocale(), text: '', value: '' })
  const [items, setItems] = useState<GalleryItem[]>([])
  const formKey = isEdit ? `edit-${numericId}` : 'create'
  const [loadedKey, setLoadedKey] = useState<string | null>(isEdit ? null : 'create')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [specsError, setSpecsError] = useState<string | null>(null)
  const [characteristicErrors, setCharacteristicErrors] = useState<Record<string, string>>({})
  /**
   * Signature of the category transition the administrator explicitly confirmed.
   *
   * A plain boolean would authorize a removal for *any* later transition: a
   * confirmation given for one category would then delete characteristics during
   * the next one. The signature binds a single confirmation to one target category
   * and one exact set of stored codes, so neither a category change nor a changed
   * orphan set can ever match it again.
   */
  const [removalConfirmation, setRemovalConfirmation] = useState<string | null>(null)
  /**
   * Transition signature the confirmation was last evaluated for, or `null` while
   * no transition was evaluated at all.
   *
   * Compared during render (not in an effect) so a stale confirmation is *reset*
   * before it can authorize anything: a confirmation for one transition must not
   * survive an edit that changes which codes need a decision. Merely comparing a
   * stored signature with the current one would reactivate an outdated
   * confirmation as soon as the very same category and orphan set reappear.
   */
  const [evaluatedTransition, setEvaluatedTransition] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [galleryError, setGalleryError] = useState<string | null>(null)
  const [specsOpen, setSpecsOpen] = useState(true)

  const [removeTarget, setRemoveTarget] = useState<GalleryItem | null>(null)

  /** URLs created for local file previews; revoked on unmount and on removal. */
  const previewUrlsRef = useRef<Set<string>>(new Set())
  /**
   * Synchronous save lock (#2).
   *
   * A rendered `disabled` attribute cannot stop a second submit dispatched in the
   * same tick, so only a ref can guarantee exactly one multipart request.
   */
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  /**
   * Exact version string this editor is based on (#4).
   *
   * Kept as the server's own ISO string: passing it through `Date` would silently
   * drop the microseconds the server compares.
   */
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | null>(null)
  /** True only after a fully confirmed creation; it disables the create warning (#3). */
  const [creationSucceeded, setCreationSucceeded] = useState(false)
  /** Normalised signature of the last confirmed server state (#3). */
  const [baseline, setBaseline] = useState<string | null>(null)
  /** 409 from the unified save, shown with an explicit “load latest” action (#4). */
  const [conflict, setConflict] = useState(false)
  /** Destructive confirmation for replacing the local draft with the server version (#4). */
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false)
  const [reloadPending, setReloadPending] = useState(false)
  const [reloadError, setReloadError] = useState<string | null>(null)
  /** Unique heading id of the destructive reload confirmation (#4). */
  const reloadTitleId = useDialogTitleId('product-reload-dialog')
  /** Single-flight guard for the recovery request. */
  const reloadRef = useRef(false)
  /** Sequence of recovery requests; a stale answer must never replace the draft. */
  const reloadSequenceRef = useRef(0)
  /** False once this form unmounted, so a late answer is dropped. */
  const mountedRef = useRef(true)

  const locale = activeLocale()
  const priceText = price.locale === locale ? price.text : formatPriceInput(price.value)
  const pricePlaceholder = locale === 'en-GB' ? '0.00' : '0,00'
  const changePrice = (text: string) => {
    setPrice(priceDraftFromText(text, locale))
    setFieldErrors((current) => ({ ...current, price: '' }))
    setServerError(null)
  }

  const categoryId = form.categoryId ? Number(form.categoryId) : 0
  // Definitions are category-scoped: every product type inside the category
  // shares them, so the editor is keyed by the category, not by the type.
  const definitions = useGetCharacteristicDefinitionsApiV1AdminCategoriesCategoryIdCharacteristicsGet(categoryId, {
    query: { enabled: categoryId > 0, retry: false },
  })
  const definitionFields = definitions.data?.fields

  const createProductFull = useCreateProductFullApiV1AdminProductsFullPost()
  const updateProductFull = useUpdateProductFullApiV1AdminProductsProductIdFullPut()

  /**
   * Mounted-lifecycle flag for asynchronous work (#4 recovery).
   *
   * The effect below is symmetric on purpose: `StrictMode` runs an extra
   * setup → cleanup → setup cycle in development, and an effect that only flips the
   * ref inside its cleanup left it `false` while the component was still mounted,
   * which silently discarded a valid recovery response. Restoring `true` in setup
   * keeps the flag meaningful after every remount, in development and production.
   */
  useEffect(() => {
    mountedRef.current = true
    // The cleanup must revoke exactly the previews this effect cycle owns. Reading
    // `previewUrlsRef.current` inside the cleanup would use whatever the ref holds
    // by then; the live Set is captured here instead, and the cleanup clears the
    // same object the component keeps writing to.
    const previewUrls = previewUrlsRef.current

    return () => {
      mountedRef.current = false
      previewUrls.forEach((url) => URL.revokeObjectURL(url))
      previewUrls.clear()
    }
  }, [])

  // The product detail is external server state: hydrate the editable draft once
  // per route. `loadedKey` guards later detail refetches so unsaved edits survive.
  // oxlint-disable react/set-state-in-effect
  useEffect(() => {
    if (loadedKey === formKey) return
    // A different product (or a fresh create form) is a different flow.
    // A pending recovery answer belongs to the previous flow and is dropped.
    reloadSequenceRef.current += 1
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    previewUrlsRef.current.clear()
    setCreationSucceeded(false)
    setConflict(false)
    setReloadConfirmOpen(false)
    setReloadError(null)
    setSaving(false)
    setFieldErrors({})
    setSpecsError(null)
    setCharacteristicErrors({})
    setRemovalConfirmation(null)
    setServerError(null)
    setGalleryError(null)
    setRemoveTarget(null)
    if (!isEdit) {
      setForm(EMPTY_FORM)
      setStoredCharacteristics({})
      setPrice({ locale: activeLocale(), text: '', value: '' })
      setItems([])
      setExpectedUpdatedAt(null)
      // A create form has no server state to compare against: the rule for create
      // is “warn until the product is really created” (#3), not a diff.
      setBaseline(null)
      setLoadedKey(formKey)
      return
    }
    const data = detail.data
    if (!data) return
    const images = data.images ?? []
    const nextForm = formFromProduct(data)
    const nextPrice = priceDraftFromText(formatPriceInput(data.price), activeLocale())
    const nextItems: GalleryItem[] = images.map((image) => ({
      key: `image-${image.id}`,
      id: image.id,
      url: image.url,
      altText: image.alt_text,
    }))
    setForm(nextForm)
    setStoredCharacteristics(storedCharacteristicsOf(data))
    setPrice(nextPrice)
    setItems(nextItems)
    // The version and the baseline come from the same response the editor shows.
    setExpectedUpdatedAt(data.updated_at)
    setBaseline(draftSignature({
      form: nextForm,
      price: nextPrice,
      gallery: nextItems,
      removableCodes: [],
    }))
    setLoadedKey(formKey)
  }, [formKey, isEdit, detail.data, loadedKey])
  // oxlint-enable react/set-state-in-effect

  const changeField = <K extends keyof ProductFormState>(key: K, value: ProductFormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => ({ ...current, [key]: '' }))
    setServerError(null)
  }

  const changeCategory = (value: string) => {
    setForm((current) => ({
      ...current,
      categoryId: value,
      productTypeId: '',
      // Definitions are category-scoped, so drafts of the previous category no
      // longer apply. The stored codes they replace are tracked so a transition
      // can only discard them after an explicit confirmation.
      characteristics: {},
    }))
    // A confirmation given for the previous target category must never authorize
    // a removal in the newly selected one.
    setRemovalConfirmation(null)
    setFieldErrors((current) => ({ ...current, categoryId: '' }))
    setSpecsError(null)
  }

  const changeProductType = (value: string) => {
    const nextType = (options.data?.categories ?? [])
      .flatMap((group) => group.product_types ?? [])
      .find((type) => String(type.id) === value)
    // A product type declares its own category. Reading it from the type instead
    // of the option group keeps the definitions right when the server scoped the
    // type to another category after the options were loaded.
    const nextCategoryId = nextType ? String(nextType.category_id) : form.categoryId
    const categoryChanged = nextCategoryId !== form.categoryId
    setForm((current) => ({
      ...current,
      productTypeId: value,
      categoryId: nextCategoryId,
      characteristics: categoryChanged ? {} : current.characteristics,
    }))
    // Only a category change invalidates the confirmation: a type of the same
    // category keeps the same definitions, so the confirmed orphan set is intact.
    if (categoryChanged) setRemovalConfirmation(null)
    setFieldErrors((current) => ({ ...current, productTypeId: '', categoryId: '' }))
    setSpecsError(null)
  }

  const changeDraft = (code: string, definition: { editor?: string | null; data_type: string }, patch: Partial<CharacteristicDraft>) => {
    setForm((current) => ({
      ...current,
      characteristics: {
        ...current.characteristics,
        // The edit intent is recorded here and only here: hydrating a value from
        // the API (or re-hydrating it after a category change or a save) leaves
        // the draft unedited, so an empty draft only deletes what the
        // administrator actually cleared.
        [code]: { ...(current.characteristics[code] ?? emptyDraft(definition)), ...patch, edited: true },
      },
    }))
    setCharacteristicErrors((current) => ({ ...current, [code]: '' }))
    setSpecsError(null)
  }

  /**
   * Refreshes everything a committed catalog mutation invalidates.
   *
   * `categories` lists the categories whose characteristic dictionary the
   * mutation can have changed: the target category of a product write, plus the
   * previous one during a transition. Image-only mutations pass `[]` because they
   * never add a dictionary value.
   */
  const invalidateCatalog = (categories: readonly (number | null | undefined)[] = []) => {
    void invalidateAfterProductChange(queryClient, categories)
  }

  /**
   * Rejects a file batch that would exceed the client-side gallery limits.
   *
   * The server re-validates the signature and the size on its own; this only keeps
   * an obviously invalid batch out of the local draft.
   */
  const validateFiles = (files: File[]): File[] | null => {
    if (items.length + files.length > MAX_IMAGES) {
      setGalleryError(t('admin.form.gallery_limit_error'))
      return null
    }
    for (const file of files) {
      if (!ALLOWED_TYPES.includes(file.type)) {
        setGalleryError(t('admin.form.gallery_type_error'))
        return null
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setGalleryError(t('admin.form.gallery_size_error'))
        return null
      }
    }
    setGalleryError(null)
    return files
  }

  /** Releases the object URL of a local file, if it still has one. */
  const releasePreview = (item: GalleryItem) => {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl)
      previewUrlsRef.current.delete(item.previewUrl)
    }
  }

  /**
   * Adds files to the local draft only (#1).
   *
   * Nothing is uploaded here: the files travel with the single save, so cancelling
   * the form leaves no trace on the server.
   */
  const handleAddFiles = (files: File[]) => {
    const accepted = validateFiles(files)
    if (!accepted) return
    const newItems: GalleryItem[] = accepted.map((file) => ({
      key: nextGalleryKey(),
      file,
      previewUrl: URL.createObjectURL(file),
    }))
    newItems.forEach((item) => {
      if (item.previewUrl) previewUrlsRef.current.add(item.previewUrl)
    })
    setItems((current) => [...current, ...newItems])
    setServerError(null)
    setConflict(false)
  }

  /** Reorders the local draft only; the array order is submitted as the cover order. */
  const reorder = (fromIndex: number, toIndex: number) => {
    setItems((current) => {
      const next = [...current]
      const [moved] = next.splice(fromIndex, 1)
      if (!moved) return current
      next.splice(toIndex, 0, moved)
      return next
    })
    setServerError(null)
    setConflict(false)
  }

  /**
   * Removes a photo from the local draft (#1).
   *
   * A stored photo is only marked for deletion here; the server removes the row
   * inside the single save, so cancelling the form changes nothing.
   */
  const removeItem = (key: string) => {
    const item = items.find((entry) => entry.key === key)
    if (!item) return
    if (item.id !== undefined) {
      setRemoveTarget(item)
      return
    }
    releasePreview(item)
    setItems((current) => current.filter((entry) => entry.key !== key))
    setServerError(null)
    setConflict(false)
  }

  /** Confirms removal of a stored photo from the draft; no request is sent. */
  const confirmRemoveImage = () => {
    const target = removeTarget
    if (!target) return
    releasePreview(target)
    setItems((current) => current.filter((entry) => entry.key !== target.key))
    setRemoveTarget(null)
    setServerError(null)
    setConflict(false)
  }

  /** Canonical amount of the current price draft, or null when it is unusable. */
  const priceAmount = (): number | null => {
    if (price.value === '') return null
    const amount = Number(price.value)
    return Number.isFinite(amount) && amount >= 0 ? amount : null
  }

  const fields = definitionFields ?? []
  /**
   * Whether the definitions belong to the currently selected category.
   *
   * While another category's definitions are still loading, `fields` is empty and
   * *every* stored code would look orphaned. No orphan set — and therefore no
   * confirmation — is derived from definitions that do not describe the target
   * category yet.
   */
  const definitionsReady = form.categoryId !== ''
    && definitions.data?.category_id === Number(form.categoryId)
  /**
   * Whether the editor moved the product into another category.
   *
   * Option identifiers belong to one definition, so after a category change no
   * stored selection can be reused — not even one whose code the target category
   * happens to share. Every stored code then needs a replacement or an explicit
   * removal, which is what the confirmation block below is for.
   */
  const categoryChanged = isEdit && detail.data !== undefined
    && form.categoryId !== String(detail.data.category.id)
  /** Codes the selected category renders a control for. */
  const editableCodes = new Set(fields.map((field) => field.code))
  /**
   * Stored codes the selected category cannot reuse as-is. Inside one category
   * that is a code the category does not define; after a transition it is every
   * stored code. A code the administrator already provided a replacement for no
   * longer needs a decision, but only a code the category renders a control for
   * can be replaced at all — a stored value without a control keeps requiring an
   * explicit confirmation.
   */
  const blockedCodes = isEdit && definitionsReady
    ? (categoryChanged
      ? Object.keys(storedCharacteristics)
      : orphanCodes(storedCharacteristics, fields)).filter(
      (code) => !editableCodes.has(code) || isDraftEmpty(form.characteristics[code]),
    )
    : []
  /** Identity of the one transition a removal confirmation is valid for. */
  const removalConfirmationKey = `${form.categoryId}:${[...blockedCodes].sort().join(',')}`
  const confirmOrphanRemoval = blockedCodes.length > 0
    && removalConfirmation === removalConfirmationKey

  /**
   * Whether leaving now would discard work (#3).
   *
   * Create: always, until a complete creation is confirmed, so an empty form is
   * still protected. Edit: only when the normalised draft really differs from the
   * last confirmed server state, so a change that was fully reverted stops
   * warning. `baseline === null` means no server state has been applied yet (the
   * form is still loading), so there is nothing to lose.
   */
  const shouldBlockNow = () => {
    if (!isEdit) return !creationSucceeded
    return baseline !== null
      && draftSignature({
        form,
        price,
        gallery: items,
        removableCodes: confirmOrphanRemoval ? blockedCodes : [],
      }) !== baseline
  }
  const { dialog: unsavedDialog, allowDeparture } = useUnsavedChangesGuard(shouldBlockNow())

  // Any change of the transition invalidates the confirmation permanently: the
  // state is reset instead of only failing a comparison, so a later transition
  // with the exact same signature cannot reuse it. The update happens during
  // render, before React commits the render that would read it.
  if (evaluatedTransition !== removalConfirmationKey) {
    setEvaluatedTransition(removalConfirmationKey)
    // The very first evaluation has nothing to invalidate.
    if (evaluatedTransition !== null) setRemovalConfirmation(null)
  }

  // Definitions arrive asynchronously, and a category change replaces them. A
  // code the target category shares with the product *with the same data type*
  // keeps showing the stored value instead of being silently treated as cleared.
  // A code whose data type changed is never reinterpreted into the new type: the
  // administrator either submits a valid replacement or confirms the removal.
  // oxlint-disable react/set-state-in-effect
  useEffect(() => {
    if (!isEdit || !definitionFields?.length) return
    // After a category change the stored option identifiers belong to the previous
    // definitions and must never be rehydrated into the target controls.
    if (categoryChanged) return
    setForm((current) => {
      let changed = false
      const characteristics = { ...current.characteristics }
      for (const field of definitionFields) {
        if (characteristics[field.code] !== undefined) continue
        const stored = storedCharacteristics[field.code]
        if (stored === undefined) continue
        if (stored.dataType !== field.data_type) continue
        characteristics[field.code] = draftFromStored(field, stored)
        changed = true
      }
      return changed ? { ...current, characteristics } : current
    })
  }, [categoryChanged, definitionFields, isEdit, storedCharacteristics])
  // oxlint-enable react/set-state-in-effect

  /**
   * The characteristic states of this submit: values to send, stored codes the
   * administrator cleared, unresolved transition codes, and validation problems.
   * Codes of the previous category are only dropped when the administrator
   * confirmed *this* transition.
   */
  const characteristicDrafts = () => buildCharacteristicPayload(
    fields,
    form.characteristics,
    storedCharacteristics,
    {
      removeCodes: confirmOrphanRemoval ? blockedCodes : [],
      // An incompatible stored value needs a decision: the payload builder never
      // reads a blank field as a removal of such a code.
      transitionCodes: blockedCodes,
    },
  )

  /**
   * Message of an invalid numeric draft, built from the field's own limits.
   *
   * The maximum and the decimal places come from the definitions endpoint, so the
   * feedback matches exactly what the server would reject.
   */
  const numericErrorText = (
    field?: { limits?: { numeric?: NumericLimitsInput | null } | null },
  ): string => {
    const limits = field?.limits?.numeric ?? null
    const base = t('admin.form.char_numeric_error', {
      max: limits?.max_value ?? '',
    })
    if (!limits || limits.decimal_places <= 0) return base
    return `${base}. ${t('admin.form.char_numeric_precision', {
      places: limits.decimal_places,
    })}`
  }

  const validation = (): boolean => {
    if (categoryId > 0 && definitions.isError) {
      setSpecsError(adminErrorText(definitions.error))
      return false
    }
    const errors: Record<string, string> = {}
    if (form.name.trim().length < 2) errors.name = t('admin.form.validation_name')
    if (!priceText.trim()) errors.price = t('admin.form.validation_price')
    else if (priceAmount() === null) {
      // Excess precision is reported separately: the amount is well formed but
      // cannot be stored exactly, and it is never rounded behind the user's back.
      errors.price = t(priceInputIssue(priceText, locale) === 'precision'
        ? 'admin.form.validation_price_precision'
        : 'admin.form.validation_price_format')
    }
    const stock = Number(form.stock)
    if (!form.stock.trim() || !Number.isSafeInteger(stock) || stock < 0) errors.stock = t('admin.form.validation_stock')
    if (!form.categoryId) errors.categoryId = t('admin.form.validation_category')
    if (!form.productTypeId) errors.productTypeId = t('admin.form.validation_type')
    if (!form.manufacturerId) errors.manufacturerId = t('admin.form.validation_manufacturer')
    setFieldErrors(errors)

    // Per-field feedback: a required value must be present and every value must
    // match its declared data type before anything is sent to the server.
    const draft = characteristicDrafts()
    const draftErrors: Record<string, string> = {}
    for (const [code, issue] of Object.entries(draft.issues)) {
      draftErrors[code] = issue === 'dimension'
        ? t('admin.form.char_dimension_error')
        : issue === 'numeric'
          ? numericErrorText(fields.find((field) => field.code === code))
          : t('admin.form.char_quantity_error', { max: MAX_QUANTITY })
    }
    setCharacteristicErrors(draftErrors)
    setSpecsError(draft.unresolved.length > 0
      ? t('admin.form.char_orphans_unresolved')
      : draft.missing.length > 0
        ? t('admin.form.specs_incomplete', {
          fields: draft.missing.map((name) => translateCharacteristicLabel(name, locale)).join(', '),
        })
        : null)
    return Object.keys(errors).length === 0
      && draft.missing.length === 0
      && draft.unresolved.length === 0
      && Object.keys(draftErrors).length === 0
  }

  /** Submitted values; the payload type is inferred from the generated union. */
  const submittedCharacteristics = (): AdminProductCreate['characteristics'] =>
    characteristicDrafts().values as unknown as AdminProductCreate['characteristics']

  const payload = (amount: number): AdminProductCreate => ({
    name: form.name.trim(),
    product_type_id: Number(form.productTypeId),
    manufacturer_id: Number(form.manufacturerId),
    price: amount.toFixed(2),
    stock_quantity: Number(form.stock),
    description: form.description,
    color: form.color || null,
    characteristics: submittedCharacteristics(),
    is_active: form.isActive,
  })

  /**
   * Applies a confirmed server snapshot to the editor (#2, #3).
   *
   * The baseline is rebuilt from the response, never from the optimistic draft, so
   * only a confirmed save can silence the unsaved-changes warning.
   */
  const applyServerSnapshot = (product: AdminProductDetailOut) => {
    const nextForm = formFromProduct(product)
    const nextPrice = priceDraftFromText(formatPriceInput(product.price), activeLocale())
    const images = product.images ?? []
    // Previews of uploaded files are obsolete once the server owns the images.
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    previewUrlsRef.current.clear()
    const nextItems: GalleryItem[] = images.map((image) => ({
      key: `image-${image.id}`,
      id: image.id,
      url: image.url,
      altText: image.alt_text,
    }))
    setForm(nextForm)
    setStoredCharacteristics(storedCharacteristicsOf(product))
    setPrice(nextPrice)
    setItems(nextItems)
    setExpectedUpdatedAt(product.updated_at)
    setRemovalConfirmation(null)
    setConflict(false)
    setServerError(null)
    setBaseline(draftSignature({
      form: nextForm,
      price: nextPrice,
      gallery: nextItems,
      removableCodes: [],
    }))
  }

  const handleSubmit = async () => {
    // Synchronous single-flight: a second submit dispatched in the same tick is
    // dropped before any request starts (#2).
    if (savingRef.current) return
    setServerError(null)
    setConflict(false)
    if (!validation()) return
    // Validation guarantees a canonical amount; an invalid draft is never sent as 0.
    const amount = priceAmount()
    if (amount === null) return
    if (isEdit && !expectedUpdatedAt) {
      // Without the version the save cannot be guarded, and guessing one would
      // silently defeat the concurrency check (#4).
      setServerError(t('common.load_error'))
      return
    }
    // Session that started the save: a slow answer is reported only while it still
    // belongs to this session.
    const session = currentSessionIdentity()

    // New files in gallery order. `upload_index` must be exactly 0..n-1 with no
    // gaps and no repeats, otherwise the server rejects the whole payload.
    const files: File[] = []
    const gallery: DesiredGalleryEntry[] = []
    for (const item of items) {
      if (item.id !== undefined) {
        gallery.push({ kind: 'existing', image_id: item.id })
        continue
      }
      if (!item.file) continue
      gallery.push({ kind: 'new', upload_index: files.length, alt_text: item.altText ?? null })
      files.push(item.file)
    }

    const draft = characteristicDrafts()
    const productPayload = payload(amount) as FullProductMetadata['product']
    // `remove_characteristics` only exists on the update payload; a create has no
    // stored values to remove.
    if (isEdit && draft.removals.length > 0) productPayload.remove_characteristics = draft.removals

    const metadata: FullProductMetadata = { product: productPayload, gallery }
    if (isEdit && expectedUpdatedAt) metadata.expected_updated_at = expectedUpdatedAt

    savingRef.current = true
    setSaving(true)
    try {
      // One multipart request carries the product, its characteristics and its
      // gallery. No Content-Type is set by hand: the generated client builds the
      // FormData and the browser adds the boundary itself.
      const saved = isEdit
        ? await updateProductFull.mutateAsync({
          productId: numericId,
          data: { metadata: JSON.stringify(metadata), files },
        })
        : await createProductFull.mutateAsync({
          data: { metadata: JSON.stringify(metadata), files },
        })
      // Exactly one confirmation, and only after the server confirmed the write.
      notifications.success(
        isEdit ? 'notifications.admin.product_saved' : 'notifications.admin.product_created',
        { session },
      )
      const previousCategory = detail.data?.category.id
      void invalidateCatalog(
        previousCategory !== undefined && previousCategory !== saved.category.id
          ? [saved.category.id, previousCategory]
          : [saved.category.id],
      )
      applyServerSnapshot(saved)
      setCreationSucceeded(true)
      if (!isEdit) {
        // Only a fully confirmed creation redirects. The departure is allowed from
        // this handler, so the guard cannot block the page's own navigation while
        // `creationSucceeded` is still the pre-commit value.
        allowDeparture()
        navigate(`/admin/products/${saved.id}/edit`, { replace: true, state: { created: true } })
      }
    } catch (error) {
      if (isEdit && error instanceof ApiError && error.status === 409) {
        // A stale version: keep every value, every File, the order and the deletion
        // markers, and offer an explicit reload instead of retrying on its own (#4).
        setConflict(true)
        setServerError(adminErrorText(error))
        notifications.error('notifications.admin.product_conflict', { session })
      } else {
        setServerError(adminErrorText(error))
        notifications.error(
          isEdit ? 'notifications.admin.product_save_failed' : 'notifications.admin.product_create_failed',
          { session },
        )
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  /**
   * Opens the destructive confirmation; nothing is replaced yet (#4).
   *
   * A 409 keeps the complete local draft, so the recovery has to be an explicit
   * decision: replacing it discards every typed value and every attached File.
   */
  const requestReloadLatest = () => {
    if (reloadRef.current || locked) return
    setReloadError(null)
    setReloadConfirmOpen(true)
  }

  /**
   * Fetches the current server version and replaces the draft with **that**.
   *
   * `detail.data` is deliberately not used: after a 409 it is still the version the
   * administrator opened, so reusing it would neither resolve the conflict nor show
   * the other administrator's change. Only a successful, freshly returned
   * `result.data` is applied, and its exact `updated_at` string becomes the next
   * `expected_updated_at` (microseconds preserved — no `Date` round trip).
   *
   * On any failure the draft, the Files, the version and the conflict state are all
   * kept, and the confirmation stays open for a later retry.
   */
  const confirmReloadLatest = async () => {
    if (reloadRef.current) return
    const session = currentSessionIdentity()
    const requestId = ++reloadSequenceRef.current
    reloadRef.current = true
    setReloadPending(true)
    setReloadError(null)
    try {
      const result = await detail.refetch({ throwOnError: false })
      // A late answer after unmount, route change or a session change is dropped.
      if (!mountedRef.current || requestId !== reloadSequenceRef.current) return
      if (!isCurrentSession(session)) return
      // `refetch` keeps the previous data on failure, so the error flag decides.
      if (result.isError || result.data === undefined) {
        setReloadError(adminErrorText(result.error) || t('admin.form.conflict_reload_failed'))
        return
      }
      applyServerSnapshot(result.data)
      setReloadConfirmOpen(false)
      setReloadError(null)
    } catch (error) {
      if (mountedRef.current && requestId === reloadSequenceRef.current) {
        setReloadError(adminErrorText(error) || t('admin.form.conflict_reload_failed'))
      }
    } finally {
      reloadRef.current = false
      // Always released: a stuck pending flag would leave the confirmation frozen
      // and the recovery impossible to retry.
      setReloadPending(false)
    }
  }

  const tabs: readonly [AdminTab, AdminTab] = [
    { key: 'product', label: t('admin.form.tab_product'), icon: FiPackage, to: '' },
    { key: 'reviews', label: t('admin.form.tab_reviews'), icon: FiMessageCircle, to: '' },
  ]

  // Tab semantics only exist when the tab strip above is actually rendered.
  const panelProps: HTMLAttributes<HTMLDivElement> = isEdit
    ? { id: adminTabPanelId(TABS_ID, tab), role: 'tabpanel', 'aria-labelledby': adminTabId(TABS_ID, tab) }
    : {}

  if (isEdit && !validId) {
    return (
      <AdminLayout footer={false}>
        <section className={`${adminCard} p-6`}>
          <AdminError message={t('admin.form.not_found')} onRetry={() => navigate('/admin/products')} />
        </section>
      </AdminLayout>
    )
  }

  // Only a request that failed **without any data** replaces the page. A failed
  // background refetch (for example the explicit "load latest version" recovery,
  // #4) keeps the loaded record, the form and the local draft on screen — the
  // project's documented rule for page-level error states.
  if (isEdit && detail.isError && detail.data === undefined) {
    const status = detail.error instanceof ApiError ? detail.error.status : 0
    return (
      <AdminLayout footer={false}>
        <section className={`${adminCard} p-6`}>
          {status === 404 ? (
            <div role="alert" className="py-10 text-center">
              <p className="text-base font-medium text-text-primary">{t('admin.form.not_found')}</p>
              <button type="button" onClick={() => navigate('/admin/products')} className={`${adminSecondaryButton} mt-4`}>
                {t('admin.products.title')}
              </button>
            </div>
          ) : (
            <AdminError message={adminErrorText(detail.error)} onRetry={() => void detail.refetch()} />
          )}
        </section>
      </AdminLayout>
    )
  }

  if (loadedKey !== formKey || options.isLoading) {
    return (
      <AdminLayout footer={false}>
        <AdminProductFormSkeleton withTabs={isEdit} />
      </AdminLayout>
    )
  }

  if (options.isError) {
    return (
      <AdminLayout footer={false}>
        <section className={`${adminCard} p-6`}>
          <AdminError message={adminErrorText(options.error)} onRetry={() => void options.refetch()} />
        </section>
      </AdminLayout>
    )
  }

  const locked = saving || updateProductFull.isPending || createProductFull.isPending
  const categoryOptions = (options.data?.categories ?? []).map(({ category }) => ({
    value: String(category.id), label: category.name,
  }))
  const selectedGroup = (options.data?.categories ?? []).find((group) => String(group.category.id) === form.categoryId)
  const typeOptions = (selectedGroup?.product_types ?? []).map((type) => ({
    value: String(type.id), label: type.name,
  }))
  const manufacturerOptions = (options.data?.manufacturers ?? []).map((maker) => ({
    value: String(maker.id), label: maker.name,
  }))
  const colors = filterOptions.data?.colors ?? []
  const colorOptions = colors.includes(form.color) || !form.color ? colors : [form.color, ...colors]
  const templateFields = definitions.data?.fields ?? []
  const submitLabel = isEdit ? t('admin.form.submit_save') : t('admin.form.submit_create')
  const submitPending = saving || createProductFull.isPending || updateProductFull.isPending || definitions.isLoading

  return (
    <AdminLayout footer={false}>
      {unsavedDialog}
      <section className={`${adminCard} px-5 py-6 sm:px-8 sm:py-8`}>
        <h1 className="text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl">
          {isEdit ? t('admin.form.edit_title') : t('admin.form.create_title')}
        </h1>
        <p className="mt-1.5 text-sm text-text-secondary">
          {isEdit ? t('admin.form.edit_subtitle') : t('admin.form.create_subtitle')}
        </p>

        {isEdit && (
          <div className="mt-6 border-b border-border">
            <AdminTabs
              tabs={tabs}
              activeKey={tab}
              label={t('admin.form.tab_product')}
              idPrefix={TABS_ID}
              onSelect={(next) => setSearchParams((current) => {
                const params = new URLSearchParams(current)
                if (next.key === 'reviews') params.set('tab', 'reviews')
                else params.delete('tab')
                return params
              }, { replace: true })}
            />
          </div>
        )}

        <div className="mt-6" {...panelProps}>
          {isEdit && tab === 'reviews' ? (
            <ProductReviewsPanel productId={numericId} focusReviewId={focusReviewId} />
          ) : (
          <form
            className="mt-6 space-y-8"
            noValidate
            onSubmit={(event) => { event.preventDefault(); void handleSubmit() }}
          >
            {conflict && (
              <div role="alert" className="rounded-lg border border-danger-border bg-danger-surface px-4 py-3 text-sm text-text-primary">
                <p className="font-medium text-danger">{t('admin.form.conflict_title')}</p>
                <p className="mt-1 text-text-secondary">{t('admin.form.conflict_hint')}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={locked} onClick={requestReloadLatest} className={adminSecondaryButton}>
                    {t('admin.form.conflict_reload')}
                  </button>
                </div>
              </div>
            )}

            <section>
              <h2 className="border-b border-border pb-3 text-lg font-semibold text-text-primary">
                {t('admin.form.section_main')}
              </h2>
              <div className="mt-4 space-y-4">
                {isEdit ? (
                  <FloatingControl id="product-name" label={`${t('admin.form.name')} *`} disabled={locked}>
                    <input
                      id="product-name"
                      value={form.name}
                      maxLength={255}
                      required
                      disabled={locked}
                      onChange={(event) => changeField('name', event.target.value)}
                      className={floatingInputClass}
                    />
                  </FloatingControl>
                ) : (
                  <TextField
                    id="product-name"
                    label={t('admin.form.name')}
                    required
                    value={form.name}
                    maxLength={255}
                    placeholder={t('admin.form.name_placeholder')}
                    disabled={locked}
                    error={fieldErrors.name}
                    onChange={(event) => changeField('name', event.target.value)}
                  />
                )}
                {isEdit && fieldErrors.name && <p className="text-xs text-danger" role="alert">{fieldErrors.name}</p>}

                <div className="grid gap-4 sm:grid-cols-3">
                  {isEdit ? (
                    <>
                      <div>
                        <FloatingControl id="product-price" label={`${t('admin.form.price')} *`} disabled={locked}>
                          <input
                            id="product-price" type="text" inputMode="decimal" placeholder={pricePlaceholder}
                            value={priceText} disabled={locked} aria-required
                            onChange={(event) => changePrice(event.target.value)}
                            className={floatingInputClass}
                          />
                        </FloatingControl>
                        {fieldErrors.price && <p className="mt-1 text-xs text-danger" role="alert">{fieldErrors.price}</p>}
                      </div>
                      <div>
                        <FloatingControl id="product-stock" label={`${t('admin.form.stock')} *`} disabled={locked}>
                          <input
                            id="product-stock" type="number" min="0" step="1" inputMode="numeric"
                            value={form.stock} disabled={locked} aria-required
                            onChange={(event) => changeField('stock', event.target.value)}
                            className={floatingInputClass}
                          />
                        </FloatingControl>
                        {fieldErrors.stock && <p className="mt-1 text-xs text-danger" role="alert">{fieldErrors.stock}</p>}
                      </div>
                      <FloatingControl id="product-status" label={t('admin.form.status')} disabled={locked}>
                        <Select
                          id="product-status"
                          value={form.isActive ? 'active' : 'inactive'}
                          disabled={locked}
                          onChange={(next) => changeField('isActive', next === 'active')}
                          options={[
                            { value: 'active', label: t('admin.status.active') },
                            { value: 'inactive', label: t('admin.status.inactive') },
                          ]}
                          className={floatingInputClass}
                        />
                      </FloatingControl>
                    </>
                  ) : (
                    <>
                      <TextField
                        id="product-price" label={t('admin.form.price')} required type="text" inputMode="decimal"
                        placeholder={pricePlaceholder} value={priceText} disabled={locked}
                        error={fieldErrors.price}
                        onChange={(event) => changePrice(event.target.value)}
                      />
                      <TextField
                        id="product-stock" label={t('admin.form.stock')} required type="number"
                        min="0" step="1" inputMode="numeric" value={form.stock} disabled={locked}
                        hint={t('admin.form.stock_hint')} error={fieldErrors.stock}
                        onChange={(event) => changeField('stock', event.target.value)}
                      />
                      <SelectField
                        id="product-status" label={t('admin.form.status')}
                        value={form.isActive ? 'active' : 'inactive'} disabled={locked}
                        onChange={(value) => changeField('isActive', value === 'active')}
                        options={[
                          { value: 'active', label: t('admin.status.active') },
                          { value: 'inactive', label: t('admin.status.inactive') },
                        ]}
                      />
                    </>
                  )}
                </div>
              </div>
            </section>

            <section className="border-t border-border pt-6">
              <h2 className="text-lg font-semibold text-text-primary">{t('admin.form.gallery')}</h2>
              <div className="mt-3">
                <ProductGalleryEditor
                  items={items}
                  disabled={locked}
                  onAddFiles={handleAddFiles}
                  onRemove={removeItem}
                  onReorder={reorder}
                  error={galleryError}
                />
              </div>
            </section>

            <section className="border-t border-border pt-6">
              <h2 className="text-lg font-semibold text-text-primary">
                {t('admin.form.section_description')}
              </h2>
              <div className="mt-4">
                {isEdit ? (
                  <FloatingControl id="product-description" label={t('admin.form.description')} disabled={locked}>
                    <textarea
                      id="product-description"
                      value={form.description}
                      rows={2}
                      maxLength={20000}
                      disabled={locked}
                      onChange={(event) => changeField('description', event.target.value)}
                      className={`${floatingInputClass} min-h-[46px] resize-y py-1`}
                    />
                  </FloatingControl>
                ) : (
                  <TextareaField
                    id="product-description"
                    label={t('admin.form.description')}
                    value={form.description}
                    rows={4}
                    maxLength={20000}
                    placeholder={t('admin.form.description_placeholder')}
                    disabled={locked}
                    onChange={(event) => changeField('description', event.target.value)}
                  />
                )}
              </div>
            </section>

            <section className="border-t border-border pt-6">
              <h2 className="text-lg font-semibold text-text-primary">
                {t('admin.form.section_classification')}
              </h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <SelectField
                  id="product-category" label={t('admin.form.category')} required
                  value={form.categoryId} disabled={locked}
                  placeholder={t('admin.form.category_placeholder')}
                  options={categoryOptions} error={fieldErrors.categoryId}
                  onChange={(value) => changeCategory(value)}
                />
                <SelectField
                  id="product-type" label={t('admin.form.product_type')} required
                  value={form.productTypeId} disabled={locked || !form.categoryId}
                  placeholder={form.categoryId ? t('admin.form.product_type_select') : t('admin.form.product_type_placeholder')}
                  options={typeOptions} error={fieldErrors.productTypeId}
                  onChange={(value) => changeProductType(value)}
                />
                <SelectField
                  id="product-manufacturer" label={t('admin.form.manufacturer')} required
                  value={form.manufacturerId} disabled={locked}
                  placeholder={t('admin.form.manufacturer_placeholder')}
                  options={manufacturerOptions} error={fieldErrors.manufacturerId}
                  onChange={(value) => changeField('manufacturerId', value)}
                />
                <SelectField
                  id="product-color" label={t('admin.form.color')}
                  value={form.color} disabled={locked}
                  placeholder={t('admin.form.color_placeholder')}
                  options={colorOptions.map((color) => ({ value: color, label: color }))}
                  onChange={(value) => changeField('color', value)}
                />
              </div>
            </section>

            <section className="border-t border-border pt-6">
              <h2 className="text-lg font-semibold text-text-primary">{t('admin.form.section_specs')}</h2>
              <p className="mt-1 text-sm text-text-secondary">{t('admin.form.specs_hint')}</p>
              <div className="mt-4 overflow-hidden rounded-xl border border-border">
                <button
                  type="button"
                  onClick={() => setSpecsOpen((open) => !open)}
                  aria-expanded={specsOpen}
                  className="flex w-full items-center justify-between gap-3 bg-surface-2 px-4 py-3 text-left"
                >
                  <span className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                    <FiSliders className="h-4 w-4 text-primary" aria-hidden="true" />
                    {t('admin.form.specs_panel')}
                  </span>
                  {specsOpen
                    ? <FiChevronUp className="h-4 w-4 text-text-muted" aria-hidden="true" />
                    : <FiChevronDown className="h-4 w-4 text-text-muted" aria-hidden="true" />}
                </button>

                {specsOpen && (
                  <div className="space-y-4 border-t border-border bg-surface p-4">
                    {!form.categoryId ? (
                      <p className="text-xs text-text-muted">{t('admin.form.specs_empty')}</p>
                    ) : definitions.isLoading ? (
                      <SkeletonRegion className="space-y-3" testId="spec-template-skeleton">
                        {[0, 1, 2].map((index) => (
                          <div key={index} className="grid items-center gap-3 sm:grid-cols-2">
                            <Skeleton className="h-11 w-full rounded-lg" />
                            <Skeleton className="h-11 w-full rounded-lg" />
                          </div>
                        ))}
                      </SkeletonRegion>
                    ) : definitions.isError ? (
                      <AdminError message={adminErrorText(definitions.error)} onRetry={() => void definitions.refetch()} compact />
                    ) : templateFields.length === 0 ? (
                      <p className="text-sm text-text-muted">{t('admin.form.specs_empty')}</p>
                    ) : (
                      templateFields.map((field) => (
                        <CharacteristicFieldEditor
                          key={field.code}
                          field={field}
                          draft={form.characteristics[field.code] ?? emptyDraft(field)}
                          disabled={locked}
                          error={characteristicErrors[field.code]}
                          onChange={(patch) => changeDraft(field.code, field, patch)}
                        />
                      ))
                    )}
                    {blockedCodes.length > 0 && (
                      <div role="alert" className="rounded-lg border border-danger-border bg-danger-surface px-4 py-3 text-sm text-text-primary">
                        <p className="font-medium text-danger">
                          {t('admin.form.char_orphans_title', { count: blockedCodes.length })}
                        </p>
                        <p className="mt-1 text-xs text-text-secondary">{blockedCodes.join(', ')}</p>
                        <label className="mt-3 flex items-start gap-2 text-xs text-text-primary">
                          <input
                            type="checkbox"
                            checked={confirmOrphanRemoval}
                            disabled={locked}
                            onChange={(event) => setRemovalConfirmation(
                              event.target.checked ? removalConfirmationKey : null,
                            )}
                            className="mt-0.5"
                          />
                          <span>{t('admin.form.char_orphans_confirm')}</span>
                        </label>
                      </div>
                    )}
                    {specsError && <p role="alert" className="text-sm text-danger">{specsError}</p>}
                  </div>
                )}
              </div>
            </section>

            {serverError && <AdminAlert message={serverError} />}

            <div className="border-t border-border pt-6">
              <button
                type="submit"
                disabled={submitPending}
                className={`${adminPrimaryButton} w-full`}
              >
                {submitPending ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
                ) : isEdit ? (
                  <FiSave className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <FiPlus className="h-5 w-5" aria-hidden="true" />
                )}
                {submitPending
                  ? t('admin.common.saving')
                  : submitLabel}
              </button>
            </div>
          </form>
          )}
        </div>
      </section>

      <DeleteConfirmationModal
        open={removeTarget !== null}
        title={t('admin.form.gallery_remove_title')}
        description={t('admin.form.gallery_remove_desc')}
        warning={t('admin.form.gallery_remove_warning')}
        note={t('admin.form.gallery_remove_note')}
        confirmLabel={t('admin.form.gallery_remove_confirm')}
        pending={false}
        error={null}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={confirmRemoveImage}
      />

      {/* #4: replacing the draft is destructive, so it is confirmed explicitly and
          only the freshly fetched server version is applied. */}
      <AdminDialog
        open={reloadConfirmOpen}
        onClose={() => { if (!reloadPending) { setReloadConfirmOpen(false); setReloadError(null) } }}
        closeDisabled={reloadPending}
        labelledBy={reloadTitleId}
        widthClass="max-w-[520px]"
      >
        <h2 id={reloadTitleId} className="text-lg font-semibold text-text-primary">
          {t('admin.form.conflict_confirm_title')}
        </h2>
        <p className="mt-2 text-sm text-text-secondary">{t('admin.form.conflict_confirm_desc')}</p>
        {reloadError && (
          <p role="alert" className="mt-3 rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-sm text-danger">
            {reloadError}
          </p>
        )}
        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={reloadPending}
            onClick={() => { setReloadConfirmOpen(false); setReloadError(null) }}
            className={adminSecondaryButton}
          >
            {t('admin.form.conflict_confirm_stay')}
          </button>
          <button
            type="button"
            disabled={reloadPending}
            onClick={() => void confirmReloadLatest()}
            className={adminPrimaryButton}
          >
            {reloadPending ? t('admin.common.loading') : t('admin.form.conflict_confirm_load')}
          </button>
        </div>
      </AdminDialog>
    </AdminLayout>
  )
}

