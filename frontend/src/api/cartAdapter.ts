import type { CartOut, OrderOut } from './generated/model'
import type { BuildComponent, CartItem, Order } from '../stores/cartStore'
import type { ProductCharacteristic } from '../data/product'
import i18n from '../i18n'
import placeholder from '../assets/placeholder.jpg'
import { buildCoverUrl } from '../utils/buildCover'

/** Structured short characteristics of a cart line, when the API sent them. */
function shortCharacteristics(value: unknown): ProductCharacteristic[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows = value.flatMap((entry: unknown): ProductCharacteristic[] => {
    if (!entry || typeof entry !== 'object') return []
    const row = entry as Record<string, unknown>
    if (typeof row.code !== 'string' || typeof row.name !== 'string') return []
    return [{
      code: row.code,
      name: row.name,
      dataType: typeof row.data_type === 'string' ? row.data_type : 'string',
      unit: typeof row.unit === 'string' ? row.unit : null,
      value: row.value,
      displayValue: typeof row.display_value === 'string' ? row.display_value : '',
      showInShort: row.show_in_short === true,
      showInDetails: row.show_in_details === true,
    }]
  })
  return rows.length > 0 ? rows : undefined
}

function components(value: unknown): BuildComponent[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    return typeof item.slot === 'string' && typeof item.product_name === 'string'
      ? [{ category: item.slot, name: item.product_name, specs: '', quantity: 1 }]
      : []
  })
}

export function cartItems(cart: CartOut): CartItem[] {
  return (cart.items ?? []).map(item => {
    if (item.kind === 'custom_build') return {
      // Only the display fallback for an unnamed build is localized; a real build
      // name is the customer's own text and is shown exactly as it was saved.
      id: item.id, name: typeof item.build_snapshot?.name === 'string' ? item.build_snapshot.name : i18n.t('cart.unnamed_build'), price: Number(item.unit_price), quantity: item.quantity,
      // Customer builds use the shared cover rule: captured case photograph, else constructor.png.
      image: buildCoverUrl(typeof item.build_snapshot?.cover_image_url === 'string' ? item.build_snapshot.cover_image_url : null), description: '', components: components(item.build_snapshot?.components), isExpanded: true,
    }
    const product = item.product
    const characteristics = shortCharacteristics(product?.short_characteristics)
    return {
      // The product name is source-owned data and is never rewritten; this label is
      // only the fallback for a line whose product is no longer available.
      id: item.id, name: typeof product?.name === 'string' ? product.name : i18n.t('cart.product_unavailable'),
      price: Number(item.unit_price), quantity: item.quantity,
      image: typeof product?.cover_image_url === 'string' ? product.cover_image_url : placeholder,
      category: typeof product?.category === 'string' ? product.category : '',
      specs: Array.isArray(product?.specs) ? product.specs.filter((spec): spec is string => typeof spec === 'string') : [],
      // Availability and live stock come from the server (#15, #22): the UI never
      // infers them from a zero price and never invents a stock number.
      isAvailable: item.is_available !== false,
      ...(item.unavailable_reason ? { unavailableReason: item.unavailable_reason } : {}),
      ...(typeof product?.stock_quantity === 'number' ? { stockQuantity: product.stock_quantity } : {}),
      ...(characteristics ? { characteristics } : {}),
    }
  })
}

export function orderFromServer(order: OrderOut): Order {
  const timestamp = Date.parse(order.created_at)
  return {
    id: order.id, ownerId: String(order.user_id), timestamp,
    total: Number(order.total_amount), itemCount: order.item_count,
    items: (order.items ?? []).map(item => {
      const isBuild = item.kind === 'custom_build'
      return {
        id: item.id, name: item.name_snapshot, price: Number(item.unit_price), quantity: item.quantity,
        total: item.line_total == null ? Number(item.unit_price) * item.quantity : Number(item.line_total),
        // Custom builds follow the shared cover rule on their historical
        // snapshot only: the captured case photograph, otherwise constructor.png.
        // A later saved-build edit never replaces this snapshot.
        image: isBuild
          ? buildCoverUrl(item.image_url_snapshot ?? null)
          : item.image_url_snapshot ?? undefined,
        timestamp,
        ...(isBuild ? { components: components(item.components_snapshot) } : {}),
      }
    }),
  }
}
