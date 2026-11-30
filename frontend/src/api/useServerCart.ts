import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { notifications } from '../lib/notifications'
import {
  addProductApiV1CartProductsPost, updateQuantityApiV1CartItemIdPatch,
  removeItemApiV1CartItemIdDelete, checkoutApiV1CartCheckoutPost,
  getGetCartApiV1CartGetQueryKey, getGetOrdersApiV1CartOrdersGetQueryKey,
  useGetCartApiV1CartGet,
} from './generated/client'

/** Cart item kind as it is known at submission time, not after the refetch. */
export type CartItemKind = 'product' | 'build'

/**
 * Account that started a cart mutation.
 *
 * Captured in `onMutate` so a slow answer can never be reported to another
 * session: the notification API drops it when the account has changed since.
 */
const ownerContext = () => ({ owner: useAccountStore.getState().activeAccountId ?? null })

const removeMessages = (kind: CartItemKind, ok: boolean) => kind === 'build'
  ? (ok ? 'notifications.cart.build_removed' : 'notifications.cart.build_remove_failed')
  : (ok ? 'notifications.cart.item_removed' : 'notifications.cart.item_remove_failed')

/**
 * The one cart boundary of the storefront.
 *
 * Every page that adds a product uses this hook, so the add-product
 * confirmation lives here and nowhere else: no card, page or caller repeats it.
 * Successful quantity changes are silent by product decision; only their
 * failures are reported.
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
    onSuccess: (_data, _variables, context) => {
      void save()
      notifications.success('notifications.cart.product_added', { accountId: context?.owner })
    },
    onError: (_error, _variables, context) => {
      notifications.error('notifications.cart.product_add_failed', { accountId: context?.owner })
    },
  })
  const update = useMutation({
    mutationFn: ({ id, quantity }: { id: number; quantity: number }) =>
      updateQuantityApiV1CartItemIdPatch(id, { quantity }),
    onMutate: ownerContext,
    onSuccess: save,
    // A successful quantity change is intentionally silent.
    onError: (_error, _variables, context) => {
      notifications.error('notifications.cart.quantity_failed', { accountId: context?.owner })
    },
  })
  const remove = useMutation({
    mutationFn: ({ id }: { id: number; kind: CartItemKind }) => removeItemApiV1CartItemIdDelete(id),
    onMutate: ownerContext,
    onSuccess: (_data, variables, context) => {
      void save()
      notifications.success(removeMessages(variables.kind, true), { accountId: context?.owner })
    },
    onError: (_error, variables, context) => {
      notifications.error(removeMessages(variables.kind, false), { accountId: context?.owner })
    },
  })
  const checkout = useMutation({ mutationFn: () => checkoutApiV1CartCheckoutPost(), onSuccess: async () => {
    await Promise.all([save(), client.invalidateQueries({ queryKey: getGetOrdersApiV1CartOrdersGetQueryKey() })])
  } })
  const addProduct = (productId: number, quantity = 1) => {
    if (!accountId) { openAuth('login'); return }
    add.mutate({ productId, quantity })
  }
  return { accountId, cart, add, update, remove, checkout, addProduct }
}
