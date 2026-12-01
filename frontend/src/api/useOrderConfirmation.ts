import { useCallback, useState } from 'react'
import type { Order } from '../stores/cartStore'
import { isCurrentSession, useAccountStore, type SessionIdentity } from '../stores/accountStore'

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
  /** Records the server-confirmed order together with the session that started it. */
  confirm: (order: Order, session: SessionIdentity) => void
  /** Closes the confirmation. It never repeats, cancels or changes an order. */
  close: () => void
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
  // Both fields are replaced by every session write, so subscribing to them
  // re-renders this hook when a login, a logout or a session expiry happens. The
  // identity itself is then read from the store, which also covers a new login of
  // the same account (a new session generation).
  useAccountStore((state) => state.activeAccountId)
  useAccountStore((state) => state.accounts)
  // A captured identity can never become current again — the generation only
  // grows — so a stale confirmation is dropped for good instead of being restored.
  const current = confirmation !== null && isCurrentSession(confirmation.session)

  const confirm = useCallback((order: Order, session: SessionIdentity) => {
    setConfirmation({ order, session })
  }, [])
  const close = useCallback(() => setConfirmation(null), [])

  return { order: current ? confirmation.order : null, confirm, close }
}
