import { useMutation, useQueryClient } from '@tanstack/react-query'
import { currentSessionIdentity, isCurrentSession, useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { notifications } from '../lib/notifications'
import {
  addProductApiV1CartProductsPost, updateQuantityApiV1CartItemIdPatch,
  removeItemApiV1CartItemIdDelete, checkoutApiV1CartCheckoutPost,
  getGetCartApiV1CartGetQueryKey, getGetOrdersApiV1CartOrdersGetQueryKey,
  useGetCartApiV1CartGet,
} from './generated/client'
import type { CartOut, ExpectedCartLine } from './generated/model'

/**
 * The quote the user is confirming at checkout (#16).
 *
 * Both values come from the last successful `GET /api/v1/cart`. `expectedTotal`
 * stays a string so no precision is lost between display and comparison, and
 * `expectedLines` proves that no single line changed, not just the sum.
 */
export interface CheckoutQuote {
  expectedTotal: string
  expectedLines: ExpectedCartLine[]
}

/** Cart item kind as it is known at submission time, not after the refetch. */
export type CartItemKind = 'product' | 'build'

/**
 * Session that started a cart mutation.
 *
 * Captured in `onMutate` so a slow answer can never be reported to another
 * session: the notification API drops it when the account or the session
 * generation has changed since.
 */
const ownerContext = () => ({ session: currentSessionIdentity() })

const removeMessages = (kind: CartItemKind, ok: boolean) => kind === 'build'
  ? (ok ? 'notifications.cart.build_removed' : 'notifications.cart.build_remove_failed')
  : (ok ? 'notifications.cart.item_removed' : 'notifications.cart.item_remove_failed')

/**
 * The one cart boundary of the storefront.
 *
 * Every page that adds a product uses this hook, so the add-product
 * confirmation (with the approved "open cart" action) lives here and nowhere
 * else: no card, page or caller repeats it. Successful quantity changes are
 * silent by product decision; only their failures are reported.
 *
 * Every successful mutation keeps its original completion contract: the success
 * callback awaits the cart invalidation, so the mutation stays pending until the
 * affected query has refreshed and a control cannot start a conflicting
 * operation while it still shows the old state. The confirmation is emitted
 * before that refresh because it reports the confirmed server mutation, not the
 * following query refresh.
 */
export function useServerCart() {
  const accountId = useAccountStore(state => state.activeAccountId)
  const openAuth = useUIStore(state => state.openAuthModal)
  const client = useQueryClient()
  const cart = useGetCartApiV1CartGet({ query: { enabled: !!accountId, retry: false } })
  const save = () => client.invalidateQueries({ queryKey: getGetCartApiV1CartGetQueryKey() })
  const add = useMutation({
    mutationFn: ({ productId, quantity }: { productId: number; quantity: number }) =>
      addProductApiV1CartProductsPost({ product_id: productId, quantity }),
    onMutate: ownerContext,
    onSuccess: async (_data, _variables, context) => {
      if (!context?.session) return
      notifications.success('notifications.cart.product_added', {
        session: context.session,
        action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
      })
      await save()
    },
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.cart.product_add_failed', { session: context.session })
    },
  })
  const update = useMutation({
    mutationFn: ({ id, quantity }: { id: number; quantity: number }) =>
      updateQuantityApiV1CartItemIdPatch(id, { quantity }),
    onMutate: ownerContext,
    onSuccess: save,
    // A successful quantity change is intentionally silent.
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.cart.quantity_failed', { session: context.session })
    },
  })
  const remove = useMutation({
    mutationFn: ({ id }: { id: number; kind: CartItemKind }) => removeItemApiV1CartItemIdDelete(id),
    onMutate: ownerContext,
    onSuccess: async (_data, variables, context) => {
      if (!context?.session) return
      notifications.success(removeMessages(variables.kind, true), { session: context.session })
      await save()
    },
    onError: (_error, variables, context) => {
      if (!context?.session) return
      notifications.error(removeMessages(variables.kind, false), { session: context.session })
    },
  })
  const checkout = useMutation({ mutationFn: (quote: CheckoutQuote) => checkoutApiV1CartCheckoutPost({
    expected_total: quote.expectedTotal,
    expected_lines: quote.expectedLines,
  }), onMutate: ownerContext, onSuccess: async (_data, _variables, context) => {
    // The server emptied the cart as part of this checkout, so the confirmed empty
    // state is written into the cache before the refresh. A refresh that then fails
    // keeps that state: the purchased contents can neither reappear nor be bought a
    // second time, and the confirmation is not affected by the refetch result.
    //
    // That write belongs to the session that paid for it only. A checkout started by
    // one account and settled after the session changed must never empty another
    // account's cached cart — and the invalidation below cannot repair it while the
    // refetch keeps failing.
    if (context?.session && isCurrentSession(context.session)) {
      client.setQueryData<CartOut>(getGetCartApiV1CartGetQueryKey(), previous => previous
        ? { ...previous, items: [], subtotal: '0.00', item_count: 0 }
        : previous)
    }
    await Promise.all([save(), client.invalidateQueries({ queryKey: getGetOrdersApiV1CartOrdersGetQueryKey() })])
  } })
  const addProduct = (productId: number, quantity = 1) => {
    if (!accountId) { openAuth('login'); return }
    add.mutate({ productId, quantity })
  }
  return { accountId, cart, add, update, remove, checkout, addProduct }
}
