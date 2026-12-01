import { useCallback, useRef, useState } from 'react'
import type { Order } from '../stores/cartStore'
import { isCurrentSession, useAccountStore, type SessionIdentity } from '../stores/accountStore'
import { reloadPage } from '../utils/reloadPage'
import { goHome } from '../utils/goHome'

/**
 * One confirmed purchase and the session that owns it.
 *
 * The order is the server's confirmed answer, never a locally calculated value,
 * and the identity is captured before the purchase request starts, so the
 * confirmation can be validated against the session that is active when it is
 * about to be displayed.
 */
export interface PurchaseConfirmation {
  order: Order
  session: SessionIdentity
}

export interface OrderConfirmation {
  /** Confirmed order of the current session, or `null` when nothing is confirmed. */
  order: Order | null
  /**
   * The stored confirmation belongs to a session that is no longer current
   * (logout, account switch, session expiry or a new generation): its private order
   * data must leave the DOM immediately instead of waiting for a dialog exit
   * animation. `false` while nothing is confirmed and for a customer dismissal.
   */
  revoked: boolean
  /** Records the server-confirmed order together with the session that started it. */
  confirm: (order: Order, session: SessionIdentity) => void
  /** Closes the confirmation without navigating: internal cleanup before another purchase. */
  close: () => void
  /**
   * The customer dismissed the confirmation dialog (its button, Escape or the
   * backdrop) after a direct purchase: closes it and reloads the current product
   * page exactly once. Never used for internal state cleanup.
   */
  dismissAndReload: () => void
  /**
   * The customer dismissed the confirmation dialog after a cart checkout: closes it
   * and opens the homepage with a full document navigation exactly once. Never used
   * for internal state cleanup.
   */
  dismissAndGoHome: () => void
}

/**
 * The purchase confirmation of one storefront page.
 *
 * Confirmed purchase state is deliberately separate from modal visibility and
 * from query state: the order is stored once, the page only decides when it is
 * closed, and neither a failed refresh nor a re-render can fabricate, repeat or
 * prolong it.
 *
 * Private order data is only rendered while the captured session is still the
 * current one. The whole account snapshot is subscribed to, because a logout
 * followed by a login into the same account changes the session generation
 * without changing the account id, and every session write replaces that
 * snapshot.
 */
export function useOrderConfirmation(): OrderConfirmation {
  const [confirmation, setConfirmation] = useState<PurchaseConfirmation | null>(null)
  // The newest confirmation, readable synchronously from the stable dismissal
  // handler: React state would still be one render behind the event that dismisses
  // the dialog.
  const latest = useRef<PurchaseConfirmation | null>(null)
  // Both fields are replaced by every session write, so subscribing to them
  // re-renders this hook when a login, a logout or a session expiry happens. The
  // identity itself is then read from the store, which also covers a new login of
  // the same account (a new session generation).
  useAccountStore((state) => state.activeAccountId)
  useAccountStore((state) => state.accounts)
  // A captured identity can never become current again — the generation only
  // grows — so a stale confirmation is dropped for good instead of being restored.
  const current = confirmation !== null && isCurrentSession(confirmation.session)
  // A stored confirmation whose session is gone was invalidated, not dismissed: the
  // pages render the dialog without its exit animation in that case, so no private
  // order detail outlives the session that owned it. `close()` and a customer
  // dismissal clear the state itself, so they never count as revoked.
  const revoked = confirmation !== null && !current

  const confirm = useCallback((order: Order, session: SessionIdentity) => {
    latest.current = { order, session }
    setConfirmation(latest.current)
  }, [])

  const close = useCallback(() => {
    latest.current = null
    setConfirmation(null)
  }, [])

  // The one protected dismissal both purchase paths share; only the departure
  // differs (the product page reloads, the cart page opens the homepage).
  const dismiss = useCallback((leave: () => void) => {
    const confirmed = latest.current
    // Only a confirmation the customer can still see ends in a departure: a
    // confirmation whose session is gone (logout, account switch, expiry) was not
    // dismissed by the customer and ends silently, and `close()` — the programmatic
    // path — never reaches a navigation at all.
    if (confirmed === null || !isCurrentSession(confirmed.session)) return
    // Clearing synchronously, before the state update, is the duplicate guard: a
    // second dismissal event in the same tick (a double press, Escape plus a
    // backdrop press during the exit animation) finds nothing left to end, so the
    // page leaves exactly once.
    latest.current = null
    setConfirmation(null)
    leave()
  }, [])

  const dismissAndReload = useCallback(() => dismiss(reloadPage), [dismiss])
  const dismissAndGoHome = useCallback(() => dismiss(goHome), [dismiss])

  return { order: current ? confirmation.order : null, revoked, confirm, close, dismissAndReload, dismissAndGoHome }
}
