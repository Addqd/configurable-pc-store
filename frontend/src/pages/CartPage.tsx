import { BackButton } from '../components/BackButton'
import { useTranslation } from 'react-i18next'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { ProductCartItem } from '../components/ProductCartItem'
import { BuildCartCard } from '../components/BuildCartCard'
import { OrderSummary } from '../components/OrderSummary'
import { useServerCart } from '../api/useServerCart'
import type { CheckoutQuote } from '../api/useServerCart'
import { cartItems, orderFromServer } from '../api/cartAdapter'
import { useOrderConfirmation } from '../api/useOrderConfirmation'
import { OrderSuccessModal } from '../components/OrderSuccessModal'
import { primaryQueryErrorStatus } from '../api/errorStatus'
import { ErrorPage } from '../components/error/ErrorPage'
import { useUIStore } from '../stores/uiStore'
import { useAccountStore, currentSessionIdentity, isCurrentSession } from '../stores/accountStore'
import type { RegularCartItem, BuildCartItem } from '../stores/cartStore'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { FiShoppingCart } from 'react-icons/fi'
import { CartSkeleton } from '../components/skeletons/StoreSkeletons'
import { ApiError } from '../api/transport'
import { getGetCartApiV1CartGetQueryKey } from '../api/generated/client'
import { useQueryClient } from '@tanstack/react-query'

export function CartPage() {
  const accountId = useAccountStore(state => state.activeAccountId)
  return <CartContent key={accountId ?? 'guest'} />
}

function CartContent() {
  const { t } = useTranslation()
  const { accountId, cart, update, remove, checkout } = useServerCart()
  const openAuth = useUIStore(state => state.openAuthModal)
  const items = cart.data ? cartItems(cart.data) : []
  // The confirmed checkout of this page: it replaces the old full-page success
  // branch and stays independent from the cart query it followed.
  const confirmation = useOrderConfirmation()
  // Synchronous duplicate guard for the order button: a second click inside the
  // same tick must never start a second checkout of the same cart.
  const checkingOut = useRef(false)
  // A rejected quote (409) is reported here, not as a generic load error (#16).
  const [conflictMessage, setConflictMessage] = useState<string | null>(null)
  const client = useQueryClient()

  // The authenticated cart is the page. A guest keeps the login requirement, a
  // confirmed checkout keeps its own state, and mutation errors stay local — only
  // a cart request that failed without data replaces the page.
  const errorStatus = accountId && !confirmation.order ? primaryQueryErrorStatus(cart) : null
  if (errorStatus) return <ErrorPage status={errorStatus} />

  const regularItems = items.filter((i): i is RegularCartItem => !('components' in i))
  const buildItems = items.filter((i): i is BuildCartItem => 'components' in i)
  // Any line the server marked unavailable blocks the whole order; the customer
  // must see which line to fix instead of discovering it at checkout (#15).
  const hasUnavailable = (cart.data?.items ?? []).some(line => line.is_available === false)
  const checkoutBlockedReason = hasUnavailable ? t('cart.checkout_blocked_unavailable') : null
  const pending = update.isPending || remove.isPending || checkout.isPending || cart.isFetching

  /**
   * The quote the customer is looking at (#16).
   *
   * The total is passed through as the server's own decimal string — never a
   * `Number(...).toFixed(2)` round trip — and every line is included so an equal
   * total with a different composition is still detected by the server.
   */
  const currentQuote = (): CheckoutQuote | null => {
    const data = cart.data
    if (!data) return null
    return {
      expectedTotal: data.subtotal,
      expectedLines: [...(data.items ?? [])]
        .sort((a, b) => a.id - b.id)
        .map(line => ({
          cart_item_id: line.id,
          quantity: line.quantity,
          unit_price: line.unit_price,
        })),
    }
  }

  const handleCheckout = async () => {
    if (checkingOut.current || items.length === 0 || checkoutBlockedReason) return
    const quote = currentQuote()
    if (!quote) return
    // The session is captured before the request starts, so the confirmation is
    // only ever shown to the sessions that placed this order.
    const session = currentSessionIdentity()
    checkingOut.current = true
    setConflictMessage(null)
    try {
      // The confirmation is the order the server created, not the contents of the
      // cart that is being emptied.
      const result = await checkout.mutateAsync(quote)
      if (isCurrentSession(session)) confirmation.confirm(orderFromServer(result.order), session)
    }
    catch (error) {
      if (isCurrentSession(session) && error instanceof ApiError && error.status === 409) {
        // Only the cart changed; order history and other caches are untouched. The
        // button stays disabled until the refreshed quote is back.
        setConflictMessage(t('cart.price_changed'))
        await client.invalidateQueries({ queryKey: getGetCartApiV1CartGetQueryKey() })
      }
      // Any other failure is displayed by the generic branch below.
    }
    finally { checkingOut.current = false }
  }

  return (
    // The cart is the one storefront page without a Footer (an approved product
    // decision), so it uses the shared shell without the shared Footer.
    <>
    <StorefrontLayout showFooter={false} mainClassName="pt-20 px-4">
        <div className="max-w-[1320px] mx-auto py-8">
          <BackButton className="mb-4" />
          {/* A price/composition conflict (#16) has its own, actionable message, so the
              generic load error is suppressed: one failure, one alert. */}
          {cart.isError || (checkout.isError && !conflictMessage) ? <p role="alert" className="text-sm text-red-500">{t('common.load_error')}</p> : null}
          {conflictMessage ? <p role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-500">{conflictMessage}</p> : null}
          {!accountId ? <div className="py-16 text-center"><p className="mb-4 text-text-muted">{t('orders.login_desc')}</p><button type="button" onClick={() => openAuth('login')} className="rounded-lg bg-primary px-6 py-2.5 font-medium text-white hover:bg-primary-hover">{t('orders.login_btn')}</button></div> : cart.isLoading ? <CartSkeleton /> : !cart.data && cart.isError ? null : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              {/* Same cart glyph the header uses, scaled to the previous illustration size. */}
              <FiShoppingCart className="w-20 h-20 text-text-muted mb-4" aria-hidden="true" />
              <h2 className="text-xl font-semibold text-text-primary mb-2">{t('cart.empty_title')}</h2>
              <p className="text-sm text-text-muted mb-4 max-w-sm">
                {t('cart.empty_desc')}
              </p>
              <div className="flex items-center gap-3">
                <Link
                  to="/catalog"
                  className="inline-flex items-center gap-2 bg-primary hover:bg-primary-hover text-white font-medium px-6 py-2.5 rounded-lg transition-colors"
                >
                  {t('cart.go_catalog')}
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </Link>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(320px,3fr)]">
              {/* Left: Product list */}
              <div className="min-w-0 rounded-2xl border border-border bg-surface p-3 shadow-[0_5px_24px_var(--color-shadow)] sm:p-4">
                <div className="divide-y divide-border">
                  {regularItems.map((item) => (
                    <ProductCartItem key={item.id} item={item} pending={pending} onQuantityChange={(id, quantity) => update.mutate({ id, quantity })} onRemove={id => remove.mutate({ id, kind: 'product' })} />
                  ))}
                </div>
                {buildItems.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {buildItems.map((item) => (
                      <BuildCartCard key={item.id} item={item} pending={pending} onQuantityChange={(id, quantity) => update.mutate({ id, quantity })} onRemove={id => remove.mutate({ id, kind: 'build' })} />
                    ))}
                  </div>
                )}
              </div>

              {/* Right: Order summary */}
              <div className="min-w-0">
                <OrderSummary onCheckout={handleCheckout} pending={pending || cart.isFetching} totalItems={cart.data?.item_count ?? 0} totalPrice={Number(cart.data?.subtotal ?? 0)} disabledReason={checkoutBlockedReason} />
              </div>
            </div>
          )}
        </div>
    </StorefrontLayout>
    <OrderSuccessModal order={confirmation.order} revoked={confirmation.revoked} onClose={confirmation.dismissAndGoHome} />
    </>
  )
}
