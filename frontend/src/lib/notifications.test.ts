import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_VISIBLE_NOTIFICATIONS, NOTIFICATION_DURATION_MS, NOTIFICATION_EXIT_MS, notifications,
} from './notifications'
import { currentSessionIdentity, useAccountStore, type SessionIdentity } from '../stores/accountStore'
import { queryClient } from '../api/queryClient'

/**
 * Lifecycle tests of the shared notification centre.
 *
 * The centre is deliberately independent of React: it owns the queue, the one
 * deadline per notification, the dismissal and the exit retention, so its timing
 * can be asserted with fake timers instead of waiting for real seconds.
 *
 * Requirement under test: a notification expires 5000 ms after it became visible,
 * whatever happens on the page. Hover, focus, an open modal dialog, a hidden
 * document, a theme change or a route change must neither pause nor restart it.
 */

const keys = () => notifications.getVisible().map((item) => item.messageKey)
const viewAt = (index = 0) => notifications.getVisible()[index]
const progressAt = (index = 0) => viewAt(index).progress
const remainingAt = (index = 0) => viewAt(index).remainingMs
/** A public notification: no session, no private data. */
const publicOptions = { session: null }

const advance = (ms: number) => { vi.advanceTimersByTime(ms) }
/** Advances past the dismissal command and the exit animation. */
const advancePastExit = () => { advance(NOTIFICATION_DURATION_MS + NOTIFICATION_EXIT_MS + 50) }

const setAccount = (id: string | null) => {
  useAccountStore.setState({
    accounts: id ? { [id]: { account: { id, email: `${id}@example.test`, username: id, displayName: id, avatar: '', createdAt: 0 } } } : {},
    activeAccountId: id,
  })
}

/** A private confirmation of the session that is current right now. */
const privateOptions = (): { session: SessionIdentity } => ({ session: currentSessionIdentity() })

const addModal = () => {
  const dialog = document.createElement('div')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('role', 'dialog')
  document.body.appendChild(dialog)
  return dialog
}

beforeEach(() => {
  vi.useFakeTimers()
  setAccount(null)
})

afterEach(() => {
  vi.useRealTimers()
  notifications.reset()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  queryClient.clear()
})

describe('notification deadline', () => {
  it('dismisses a notification exactly five seconds after it became visible', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    expect(keys()).toEqual(['notifications.cart.product_added'])
    expect(progressAt()).toBe(1)

    advance(NOTIFICATION_DURATION_MS - 100)
    expect(keys()).toHaveLength(1)
    expect(remainingAt()).toBeGreaterThan(0)

    // The deadline is reached: the countdown is over and the card starts exiting.
    advance(150)
    expect(viewAt().phase).toBe('exiting')
    expect(progressAt()).toBe(0)

    // The record is dropped once the documented exit animation is over.
    advance(NOTIFICATION_EXIT_MS + 50)
    expect(keys()).toHaveLength(0)
  })

  it('renders the approved progress at one-second intervals', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    expect(progressAt()).toBeCloseTo(1, 5)
    for (const second of [1, 2, 3, 4]) {
      advance(1000)
      // The bar is repainted on a browser frame, so a few milliseconds of lag
      // around the exact milestone are expected — never a different deadline.
      expect(progressAt()).toBeCloseTo(1 - second * 0.2, 1)
      expect(remainingAt()).toBeCloseTo(NOTIFICATION_DURATION_MS - second * 1000, -2)
    }
    advance(1000)
    expect(progressAt()).toBe(0)
  })

  it('keeps the progress bar and the dismissal on one deadline', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    advance(NOTIFICATION_DURATION_MS / 2)
    // Half of the lifetime has passed: half of the bar is left.
    expect(progressAt()).toBeCloseTo(0.5, 1)
    expect(remainingAt()).toBeCloseTo(NOTIFICATION_DURATION_MS / 2, -2)
    advance(NOTIFICATION_DURATION_MS / 2)
    expect(viewAt().phase).toBe('exiting')
  })

  it('dismisses while a modal dialog stays open', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    const dialog = addModal()
    advance(1000)
    const open = progressAt()
    advance(1000)
    // The open dialog no longer holds the countdown back.
    expect(progressAt()).toBeLessThan(open)
    advance(NOTIFICATION_DURATION_MS - 2000)
    expect(viewAt().phase).toBe('exiting')
    dialog.remove()
  })

  it('does not extend the deadline across a hidden and visible document', () => {
    const stop = notifications.watchEnvironment()
    notifications.success('notifications.cart.product_added', publicOptions)
    advance(1000)

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    advance(2000)
    hidden.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))

    // Two more seconds of the same lifetime are gone: returning to the document
    // neither restarts nor extends anything.
    expect(progressAt()).toBeCloseTo(0.4, 1)
    advance(2000)
    expect(viewAt().phase).toBe('exiting')
    stop()
  })

  it('reconciles an expired deadline instead of presenting a stale card', () => {
    const stop = notifications.watchEnvironment()
    notifications.success('notifications.cart.product_added', publicOptions)
    advance(1000)

    // A throttled background tab: the deadline passes while no timer or frame
    // callback runs, so only the clock can tell that the card is over.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(viewAt().phase).toBe('exiting')
    expect(progressAt()).toBe(0)
    expect(remainingAt()).toBe(0)
    clock.mockRestore()
    stop()
  })

  it('stops timer work when dismissal begins and keeps the content during the exit', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    advance(NOTIFICATION_DURATION_MS)

    // The card still holds its own presentation: no blank card while it leaves.
    expect(viewAt()).toMatchObject({
      messageKey: 'notifications.cart.product_added',
      phase: 'exiting',
      progress: 0,
    })
    // Only the exit removal is still scheduled; the countdown no longer runs.
    expect(vi.getTimerCount()).toBe(1)

    advance(NOTIFICATION_EXIT_MS + 50)
    expect(keys()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('dismisses immediately on manual close and leaves no timer behind', () => {
    const first = notifications.success('notifications.cart.product_added', publicOptions) as string
    const second = notifications.info('notifications.clipboard.link_copied', publicOptions) as string
    expect(keys()).toHaveLength(2)

    notifications.dismiss(first)
    // Manual dismissal uses the same exit animation as the deadline.
    expect(viewAt().phase).toBe('exiting')
    advance(NOTIFICATION_EXIT_MS + 10)
    expect(keys()).toEqual(['notifications.clipboard.link_copied'])
    expect(viewAt().id).toBe(second)

    notifications.dismiss(second)
    advance(NOTIFICATION_EXIT_MS + 10)
    expect(keys()).toHaveLength(0)
    // Every dismissed notification cancelled all of its timer work.
    expect(vi.getTimerCount()).toBe(0)
    advance(10_000)
    expect(keys()).toHaveLength(0)
  })

  it('ignores a second dismissal of the same notification', () => {
    const id = notifications.success('notifications.cart.product_added', publicOptions) as string
    const dismissed: string[] = []
    const stop = notifications.onDismiss((dismissedId) => dismissed.push(dismissedId))
    notifications.dismiss(id)
    notifications.dismiss(id)
    advance(NOTIFICATION_EXIT_MS + 10)
    notifications.dismiss(id)
    stop()
    expect(dismissed).toEqual([id])
  })

  it('keeps every notification on its own deadline', () => {
    notifications.success('notifications.favorites.added', publicOptions)
    advance(2000)
    notifications.success('notifications.favorites.removed', publicOptions)
    advance(1000)
    expect(progressAt(0)).toBeLessThan(progressAt(1))
    // The first one reaches its deadline 2 s before the second one.
    advance(2100)
    expect(viewAt(0).phase).toBe('exiting')
    expect(viewAt(1).phase).toBe('live')
    advancePastExit()
    expect(keys()).toHaveLength(0)
  })
})

describe('notification queue', () => {
  it('shows at most three notifications at once', () => {
    for (const key of ['a', 'b', 'c']) notifications.success(`notifications.${key}`, publicOptions)
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])
    notifications.success('notifications.d', publicOptions)
    expect(keys()).toHaveLength(MAX_VISIBLE_NOTIFICATIONS)
  })

  it('serves the queue in order once a slot is free', () => {
    notifications.success('notifications.a', publicOptions)
    advance(1000)
    notifications.success('notifications.b', publicOptions)
    advance(1000)
    notifications.success('notifications.c', publicOptions)
    advance(1000)
    notifications.success('notifications.d', publicOptions)
    notifications.success('notifications.e', publicOptions)
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])

    // `a` reaches its deadline and leaves the list after its exit animation; the
    // oldest queued card then takes the freed slot.
    advance(2200)
    expect(keys()).toEqual(['notifications.b', 'notifications.c', 'notifications.d'])
    expect(progressAt(2)).toBeCloseTo(1, 1)

    advance(1000)
    expect(keys()).toEqual(['notifications.c', 'notifications.d', 'notifications.e'])
  })

  it('does not spend a queued notification’s lifetime before it is shown', () => {
    notifications.success('notifications.a', publicOptions)
    advance(1000)
    notifications.success('notifications.b', publicOptions)
    advance(1000)
    notifications.success('notifications.c', publicOptions)
    advance(1000)
    notifications.success('notifications.d', publicOptions)
    // Almost two more seconds pass while `d` waits in the queue.
    advance(1900)
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])
    advance(300)
    expect(keys()).toContain('notifications.d')
    // `d` gets its own full five seconds now that it is readable.
    expect(progressAt(2)).toBeGreaterThan(0.9)
    advance(4000)
    expect(keys()).toContain('notifications.d')
  })
})

describe('notification teardown', () => {
  it('clears records, timers and toasts when the subsystem is torn down', () => {
    const stop = notifications.watchEnvironment()
    const dismissed: string[] = []
    const stopDismiss = notifications.onDismiss((id) => dismissed.push(id))
    notifications.success('notifications.cart.product_added', publicOptions)
    notifications.success('notifications.b', publicOptions)
    advance(1000)

    stop()

    expect(keys()).toHaveLength(0)
    // The renderer was told to remove both toasts.
    expect(dismissed).toHaveLength(2)
    // No animation frame and no scheduled dismissal is left behind.
    expect(vi.getTimerCount()).toBe(0)
    advance(10_000)
    expect(keys()).toHaveLength(0)
    stopDismiss()
  })

  it('survives a StrictMode setup/cleanup/setup cycle with one working runtime', () => {
    // React StrictMode runs every effect, cleans it up and runs it again.
    const first = notifications.watchEnvironment()
    first()
    const second = notifications.watchEnvironment()

    notifications.success('notifications.cart.product_added', privateOptions())
    expect(keys()).toHaveLength(1)

    // The remaining runtime is the only one subscribed: exactly one clear happens.
    setAccount('account-b')
    expect(keys()).toHaveLength(0)
    second()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('notification sessions', () => {
  it('clears visible and queued notifications when the account changes', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()

    for (const key of ['a', 'b', 'c', 'd']) notifications.success(`notifications.${key}`, privateOptions())
    expect(keys()).toHaveLength(3)

    setAccount('account-b')
    expect(keys()).toHaveLength(0)
    // The queued entry of the previous session is gone as well.
    advance(10_000)
    expect(keys()).toHaveLength(0)
    stop()
  })

  it('clears everything when the account logs out and accepts a public confirmation', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()
    notifications.success('notifications.account.saved', privateOptions())
    setAccount(null)
    expect(keys()).toHaveLength(0)
    // The password-change confirmation is deliberately public: it carries no
    // account data and is still readable after its own session is gone.
    notifications.success('notifications.account.password_changed', publicOptions)
    expect(keys()).toEqual(['notifications.account.password_changed'])
    stop()
  })

  it('never shows a delayed answer of a session that is already gone', () => {
    setAccount('account-b')
    const stop = notifications.watchEnvironment()

    // A slow mutation started by `account-a` settles after the switch.
    const id = notifications.success('notifications.builder.saved', { session: { accountId: 'account-a', generation: 0 } })
    expect(id).toBeNull()
    expect(keys()).toHaveLength(0)

    // The current session still gets its own confirmations.
    expect(notifications.success('notifications.builder.saved', privateOptions())).not.toBeNull()
    expect(keys()).toEqual(['notifications.builder.saved'])
    stop()
  })

  it('rejects a delayed answer from a previous login into the same account', async () => {
    document.cookie = 'csrf_token=test; path=/'
    setAccount('9')
    const stop = notifications.watchEnvironment()
    // Captured before the session ends, like a mutation that is still in flight.
    const captured = currentSessionIdentity()
    expect(captured.accountId).toBe('9')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Logged out' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ))
    await useAccountStore.getState().logout()
    expect(currentSessionIdentity().accountId).toBeNull()
    expect(keys()).toHaveLength(0)

    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/login')
      ? new Response(JSON.stringify({ access_token: 'access', token_type: 'bearer' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ id: 9, email: 'a@example.test', username: 'account-1', display_name: 'A', avatar_url: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }))))
    expect((await useAccountStore.getState().login('account-1', 'secret')).success).toBe(true)
    // Logged into the same account again — but in a different session.
    expect(currentSessionIdentity().accountId).toBe('9')
    expect(currentSessionIdentity().generation).not.toBe(captured.generation)

    // The answer of the old session is still refused.
    expect(notifications.success('notifications.builder.saved', { session: captured })).toBeNull()
    expect(keys()).toHaveLength(0)
    // The new session gets its own confirmation.
    expect(notifications.success('notifications.builder.saved', privateOptions())).not.toBeNull()
    stop()
    document.cookie = 'csrf_token=; Max-Age=0; path=/'
  })

  it('binds a private notification to the session that created it', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()
    notifications.info('notifications.clipboard.link_copied', privateOptions())
    expect(keys()).toHaveLength(1)
    // Bound to the session, so an account change removes it.
    setAccount('account-b')
    expect(keys()).toHaveLength(0)
    stop()
  })
})

describe('notification variants', () => {
  it('keeps the requested variant and message', () => {
    notifications.success('notifications.cart.product_added', publicOptions)
    notifications.error('notifications.cart.product_add_failed', publicOptions)
    notifications.info('notifications.clipboard.article_copied', publicOptions)
    expect(notifications.getVisible().map((item) => item.variant)).toEqual(['success', 'error', 'info'])
  })

  it('supports the warning variant and an optional navigation action', () => {
    notifications.warning('notifications.cart.quantity_failed', {
      session: null,
      action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
    })
    const [view] = notifications.getVisible()
    expect(view.variant).toBe('warning')
    expect(view.action).toEqual({ labelKey: 'notifications.actions.open_cart', to: '/cart' })
  })
})
