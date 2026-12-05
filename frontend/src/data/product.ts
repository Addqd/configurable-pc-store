/**
 * Structured product characteristic, mirroring one entry of the API
 * `CharacteristicValueOut`. `value` keeps its native shape (a scalar, a boolean,
 * a list of option values or an ordered triple of dimensions); `options` carries
 * the explicit dictionary selections with their repeat count; `displayValue` is
 * the server-rendered, ready-to-show string.
 */
export interface ProductCharacteristicOption {
  optionId: number
  value: string
  quantity: number
}

export interface ProductCharacteristic {
  code: string
  name: string
  dataType: string
  /** Editor behaviour: select, boolean, multiselect, connector_quantity, dimensions. */
  editor?: string
  unit?: string | null
  value: unknown
  options?: ProductCharacteristicOption[]
  displayValue: string
  showInShort: boolean
  showInDetails: boolean
}

export interface Product {
  id: number
  name: string
  category: string
  type: string
  color?: string
  rating: number
  reviewCount: number
  addedAt: string
  onSale?: boolean
  manufacturer: string
  /** Display lines for compact summaries (already formatted by the server). */
  specs: string[]
  shortSpecs?: string[]
  /**
   * Structured characteristic values by `code`.
   *
   * Builder and compatibility UI read technical values from here instead of
   * parsing display strings, so no fact is inferred from marketing text.
   */
  characteristics?: ProductCharacteristic[]
  graphicsChipBrand?: 'AMD' | 'NVIDIA'
  price: number
  image: string
  slug: string
  /**
   * Whether the product can be bought right now (#14).
   *
   * A TypeScript DTO only — no database column. A saved build may reference a
   * deactivated component: it stays visible and replaceable in the configurator,
   * but is never presented as purchasable.
   */
  isActive?: boolean
  /**
   * Server category slug of the summary (`item.category.slug`).
   *
   * Front-end only, never a backend column change. It lets presentation code
   * classify a product (for example the 3:2 artwork of prebuilt PCs) from stable
   * API data instead of depending on a localized display name.
   */
  categorySlug?: string
}

/** Look up one structured characteristic by its stable code. */
export function characteristicOf(
  product: Product | null | undefined,
  code: string,
): ProductCharacteristic | undefined {
  return product?.characteristics?.find((item) => item.code === code)
}

/** Ready-to-render value of one characteristic, or null when it is absent. */
export function characteristicText(
  product: Product | null | undefined,
  code: string,
): string | null {
  const value = characteristicOf(product, code)?.displayValue
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Strict numeric value of one characteristic; booleans and strings never count. */
export function characteristicNumber(
  product: Product | null | undefined,
  code: string,
): number | null {
  const value = characteristicOf(product, code)?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Ordered string list value of one characteristic. */
export function characteristicTextList(
  product: Product | null | undefined,
  code: string,
): string[] | null {
  const value = characteristicOf(product, code)?.value
  if (!Array.isArray(value) || value.length === 0) return null
  return value.every((item) => typeof item === 'string')
    ? (value as string[])
    : null
}

/**
 * Explicit dictionary selections of one characteristic, with their repeat count.
 *
 * Connector coverage and any other quantity-sensitive display read from here, so
 * no client has to count duplicates inside a list.
 */
export function characteristicOptions(
  product: Product | null | undefined,
  code: string,
): ProductCharacteristicOption[] | null {
  const options = characteristicOf(product, code)?.options
  return options && options.length > 0 ? options : null
}
