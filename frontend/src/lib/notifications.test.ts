import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_VISIBLE_NOTIFICATIONS, NOTIFICATION_DURATION_MS, notifications } from './notifications'
import { useAccountStore } from '../stores/accountStore'

/**
 * Lifecycle tests of the shared notification centre.
 *
 * The centre is deliberately independent of React: it owns the queue, the one
 * countdown per notification and the dismissal, so its timing can be asserted
 * with fake timers instead of waiting for real seconds.
 */

const keys = () => notifications.getVisible().map((item) => item.messageKey)
const progressAt = (index = 0) => notifications.getVisible()[index].progress
const remainingAt = (index = 0) => notifications.getVisible()[index].remainingMs

/** Advances the fake clock; the frame loop runs at the browser's frame rate. */
const advance = (ms: number) => { vi.advanceTimersByTime(ms) }

const setAccount = (id: string | null) => {
  useAccountStore.setState({
    accounts: id ? { [id]: { account: { id, email: `${id}@example.test`, username: id, displayName: id, avatar: '', createdAt: 0 } } } : {},
    activeAccountId: id,
  })
}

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
})

describe('notification lifecycle', () => {
  it('dismisses a notification after exactly the approved five seconds', () => {
    notifications.success('notifications.cart.product_added')
    expect(keys()).toEqual(['notifications.cart.product_added'])
    expect(progressAt()).toBe(1)

    advance(NOTIFICATION_DURATION_MS - 100)
    expect(keys()).toHaveLength(1)
    expect(remainingAt()).toBeGreaterThan(0)

    advance(150)
    expect(keys()).toHaveLength(0)
  })

  it('keeps the progress bar and the dismissal on the same number', () => {
    notifications.success('notifications.cart.product_added')
    advance(NOTIFICATION_DURATION_MS / 2)
    // Half of the lifetime has passed: half of the bar is left.
    expect(progressAt()).toBeCloseTo(0.5, 1)
    expect(remainingAt()).toBeCloseTo(NOTIFICATION_DURATION_MS / 2, -2)
    advance(NOTIFICATION_DURATION_MS / 2 + 50)
    expect(keys()).toHaveLength(0)
  })

  it('pauses on hover and resumes from the same remaining time', () => {
    const id = notifications.success('notifications.cart.product_added') as string
    advance(2000)
    const beforeHover = progressAt()
    expect(beforeHover).toBeCloseTo(0.6, 1)

    notifications.setPause(id, 'hover', true)
    advance(3000)
    expect(progressAt()).toBeCloseTo(beforeHover, 3)
    expect(keys()).toHaveLength(1)

    notifications.setPause(id, 'hover', false)
    advance(1000)
    // 5000 - 2000 - 1000 = 2000 ms left.
    expect(progressAt()).toBeCloseTo(0.4, 1)
  })

  it('pauses on keyboard focus as well and keeps the countdown once focus leaves', () => {
    const id = notifications.success('notifications.cart.product_added') as string
    advance(1000)
    notifications.setPause(id, 'focus', true)
    advance(2500)
    expect(progressAt()).toBeCloseTo(0.8, 1)
    notifications.setPause(id, 'focus', false)
    advance(500)
    expect(progressAt()).toBeCloseTo(0.7, 1)
  })

  it('never restarts the countdown across repeated pause and resume cycles', () => {
    const id = notifications.success('notifications.cart.product_added') as string
    const active: number[] = []
    for (let cycle = 0; cycle < 5; cycle += 1) {
      const before = progressAt()
      advance(500)
      notifications.setPause(id, 'hover', true)
      active.push(before - progressAt())
      advance(1000)
      // The paused second is not consumed.
      expect(progressAt()).toBeCloseTo(before - 0.1, 1)
      notifications.setPause(id, 'hover', false)
    }
    // Five active half-seconds: 2.5 s of the 5 s lifetime are gone.
    expect(progressAt()).toBeCloseTo(0.5, 1)
    advance(2600)
    expect(keys()).toHaveLength(0)
  })

  it('keeps a notification paused while any of its pause reasons is active', () => {
    const id = notifications.success('notifications.cart.product_added') as string
    notifications.setPause(id, 'hover', true)
    notifications.setPause(id, 'focus', true)
    notifications.setPause(id, 'hover', false)
    advance(4000)
    // Focus is still inside the card: nothing was consumed.
    expect(progressAt()).toBeCloseTo(1, 2)
    notifications.setPause(id, 'focus', false)
    advance(1000)
    expect(progressAt()).toBeCloseTo(0.8, 1)
  })

  it('dismisses immediately on manual close and leaves no timer behind', () => {
    const first = notifications.success('notifications.cart.product_added') as string
    const second = notifications.info('notifications.clipboard.link_copied') as string
    expect(keys()).toHaveLength(2)

    notifications.dismiss(first)
    expect(keys()).toEqual(['notifications.clipboard.link_copied'])
    expect(notifications.getVisible()[0].id).toBe(second)

    notifications.dismiss(second)
    expect(keys()).toHaveLength(0)
    // A dismissed notification cancels all of its timer work.
    expect(vi.getTimerCount()).toBe(0)
    advance(10_000)
    expect(keys()).toHaveLength(0)
  })

  it('ignores a second dismissal of the same notification', () => {
    const id = notifications.success('notifications.cart.product_added') as string
    const dismissed: string[] = []
    const stop = notifications.onDismiss((dismissedId) => dismissed.push(dismissedId))
    notifications.dismiss(id)
    notifications.dismiss(id)
    stop()
    expect(dismissed).toEqual([id])
  })

  it('keeps every notification on its own lifecycle', () => {
    notifications.success('notifications.favorites.added')
    advance(2000)
    notifications.success('notifications.favorites.removed')
    advance(1000)
    const [first, second] = notifications.getVisible()
    expect(first.progress).toBeLessThan(second.progress)
    advance(2100)
    // The first one is gone, the second is still running.
    expect(keys()).toEqual(['notifications.favorites.removed'])
  })
})

describe('notification queue', () => {
  it('shows at most three notifications at once', () => {
    for (const key of ['a', 'b', 'c']) notifications.success(`notifications.${key}`)
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])
    notifications.success('notifications.d')
    expect(keys()).toHaveLength(MAX_VISIBLE_NOTIFICATIONS)
  })

  it('serves the queue in order and starts the countdown when a card becomes visible', () => {
    // Staggered creation gives each card its own deadline, so exactly one slot
    // frees at a time.
    notifications.success('notifications.a')
    advance(1000)
    notifications.success('notifications.b')
    advance(1000)
    notifications.success('notifications.c')
    advance(1000)
    notifications.success('notifications.d')
    notifications.success('notifications.e')
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])

    // The first slot frees 5 s after `a` appeared and is taken by the oldest
    // queued entry, which starts with a full lifetime.
    advance(2100)
    expect(keys()).toEqual(['notifications.b', 'notifications.c', 'notifications.d'])
    expect(progressAt(2)).toBeCloseTo(1, 1)

    // The next slot frees 5 s after `b` appeared, then the oldest queued entry
    // of the previous test is gone and only `e` follows.
    advance(1000)
    expect(keys()).toEqual(['notifications.c', 'notifications.d', 'notifications.e'])
  })

  it('does not expire a queued notification before it is displayed', () => {
    notifications.success('notifications.a')
    advance(1000)
    notifications.success('notifications.b')
    advance(1000)
    notifications.success('notifications.c')
    advance(1000)
    notifications.success('notifications.d')
    // Almost two more seconds pass while `d` waits in the queue.
    advance(1900)
    expect(keys()).toEqual(['notifications.a', 'notifications.b', 'notifications.c'])
    advance(200)
    expect(keys()).toContain('notifications.d')
    // `d` gets its own full five seconds now that it is readable.
    expect(progressAt(2)).toBeGreaterThan(0.95)
    advance(4500)
    expect(keys()).toContain('notifications.d')
  })
})

describe('notification holds', () => {
  it('pauses every countdown while a modal dialog is open', () => {
    notifications.success('notifications.cart.product_added')
    advance(1000)
    const dialog = addModal()
    advance(100)
    const whileModal = progressAt()
    advance(3000)
    expect(progressAt()).toBeCloseTo(whileModal, 2)

    dialog.remove()
    advance(500)
    // Back to counting down from the remaining time.
    expect(progressAt()).toBeLessThan(whileModal)
    advance(4200)
    expect(keys()).toHaveLength(0)
  })

  it('pauses while the document is hidden', () => {
    const stop = notifications.watchEnvironment()
    notifications.success('notifications.cart.product_added')
    advance(1000)
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    advance(3000)
    expect(progressAt()).toBeCloseTo(0.8, 1)
    hidden.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    advance(1000)
    expect(progressAt()).toBeCloseTo(0.6, 1)
    stop()
  })
})

describe('notification account isolation', () => {
  it('clears visible and queued notifications when the account changes', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()

    for (const key of ['a', 'b', 'c', 'd']) notifications.success(`notifications.${key}`, { accountId: 'account-a' })
    expect(keys()).toHaveLength(3)

    setAccount('account-b')
    expect(keys()).toHaveLength(0)
    // The queued entry of the previous session is gone as well.
    advance(10_000)
    expect(keys()).toHaveLength(0)
    stop()
  })

  it('clears everything when the account logs out', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()
    notifications.success('notifications.account.saved', { accountId: 'account-a' })
    setAccount(null)
    expect(keys()).toHaveLength(0)
    stop()
  })

  it('never shows a delayed answer of a session that is already gone', () => {
    setAccount('account-b')
    const stop = notifications.watchEnvironment()

    // A slow mutation started by `account-a` settles after the switch.
    const id = notifications.success('notifications.builder.saved', { accountId: 'account-a' })
    expect(id).toBeNull()
    expect(keys()).toHaveLength(0)

    // The current session still gets its own confirmations.
    expect(notifications.success('notifications.builder.saved', { accountId: 'account-b' })).not.toBeNull()
    expect(keys()).toEqual(['notifications.builder.saved'])
    stop()
  })

  it('binds a notification to the session active at call time', () => {
    setAccount('account-a')
    const stop = notifications.watchEnvironment()
    notifications.info('notifications.clipboard.link_copied')
    const [view] = notifications.getVisible()
    expect(view).toBeTruthy()
    // Bound to the session, so an account change removes it.
    setAccount('account-b')
    expect(keys()).toHaveLength(0)
    stop()
  })
})

describe('notification variants', () => {
  it('keeps the requested variant and message', () => {
    notifications.success('notifications.cart.product_added')
    notifications.error('notifications.cart.product_add_failed')
    notifications.info('notifications.clipboard.article_copied')
    expect(notifications.getVisible().map((item) => item.variant)).toEqual(['success', 'error', 'info'])
  })

  it('supports the warning variant and an optional navigation action', () => {
    notifications.warning('notifications.cart.quantity_failed', {
      action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
    })
    const [view] = notifications.getVisible()
    expect(view.variant).toBe('warning')
    expect(view.action).toEqual({ labelKey: 'notifications.actions.open_cart', to: '/cart' })
  })
})
