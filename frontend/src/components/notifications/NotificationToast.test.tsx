import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { Toaster } from '../ui/sonner'
import {
  NOTIFICATION_DURATION_MS, NOTIFICATION_EXIT_MS, notifications,
} from '../../lib/notifications'
import { currentSessionIdentity } from '../../stores/accountStore'

/**
 * Rendered presentation of the shared notification.
 *
 * The lifecycle itself is asserted in `lib/notifications.test.ts`; here the card
 * is mounted through the one global Toaster to prove what a user actually sees:
 * variant icon, localized message, accessible role, close button, progress bar,
 * the three-card limit, the exit animation and the "no pause" rule.
 */

const renderToaster = () => render(
  <MemoryRouter>
    <Toaster />
  </MemoryRouter>,
)

const cards = () => screen.queryAllByTestId('pc-notification')
const messageOf = (index = 0) => cards()[index].querySelector('.pc-notification__message')?.textContent
const progressOf = (index = 0) => Number(
  /scaleX\(([\d.]+)\)/.exec(screen.queryAllByTestId('pc-notification-progress')[index].style.transform)?.[1],
)

/** A public notification: no session, no private data. */
const publicOptions = { session: null }
const privateOptions = () => ({ session: currentSessionIdentity() })

/**
 * Sonner publishes a new toast in a `setTimeout`, so a fake clock has to advance
 * once before the card exists in the DOM.
 */
const flushToasts = (ms = 20) => { act(() => { vi.advanceTimersByTime(ms) }) }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  notifications.reset()
})

describe('NotificationToast', () => {
  it('renders a localized success message with its variant', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', publicOptions) })
    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(messageOf()).toBe('Товар добавлен в корзину')
    expect(cards()[0].getAttribute('data-variant')).toBe('success')
    expect(cards()[0].className).toContain('pc-notification--success')
    // Non-error notifications are announced politely, without stealing focus.
    expect(cards()[0].getAttribute('role')).toBe('status')
  })

  it('announces an error assertively and keeps the message readable', async () => {
    renderToaster()
    act(() => { notifications.error('notifications.builder.save_failed', publicOptions) })
    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(cards()[0].getAttribute('role')).toBe('alert')
    expect(messageOf()).toBe('Не удалось сохранить сборку')
  })

  it('renders the information and warning variants', async () => {
    renderToaster()
    act(() => {
      notifications.info('notifications.clipboard.article_copied', publicOptions)
      notifications.warning('notifications.cart.quantity_failed', publicOptions)
    })
    await waitFor(() => expect(cards()).toHaveLength(2))
    const rendered = cards().map((card) => ({
      variant: card.getAttribute('data-variant'),
      message: card.querySelector('.pc-notification__message')?.textContent,
    }))
    // The list presents the newest card first; every variant carries its own
    // icon and message.
    expect(rendered).toEqual([
      { variant: 'warning', message: 'Не удалось изменить количество' },
      { variant: 'info', message: 'Артикул скопирован' },
    ])
  })

  it('shows the countdown bar at almost full width after appearance', () => {
    vi.useFakeTimers()

    renderToaster()

    act(() => {
      notifications.success(
        'notifications.cart.product_added',
        publicOptions,
      )
    })

    // The card has been on screen for 20 ms of its five-second run, so the one
    // deadline makes the bar 4980 / 5000 = 0.996 full. Nothing here depends on how
    // fast the runner renders; the fake clock drives `performance.now`, the timers
    // and the animation frames the countdown uses.
    flushToasts(20)

    expect(cards()).toHaveLength(1)

    // One frame of rendering may measure the most recent animation frame, so the
    // approved range stays instead of an exact transform value.
    expect(progressOf()).toBeGreaterThan(0.98)
    expect(progressOf()).toBeLessThanOrEqual(1)
  })

  it('dismisses on the close button and keeps the content through the exit animation', () => {
    vi.useFakeTimers()
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', publicOptions) })
    flushToasts()
    expect(cards()).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }))

    // The card starts leaving, but it is not blank while it disappears.
    expect(notifications.getVisible()[0].phase).toBe('exiting')
    expect(cards()).toHaveLength(1)
    expect(messageOf()).toBe('Товар добавлен в корзину')

    act(() => { vi.advanceTimersByTime(NOTIFICATION_EXIT_MS + 50) })
    expect(cards()).toHaveLength(0)
    expect(notifications.getVisible()).toHaveLength(0)
  })

  it('offers the approved navigation action and dismisses on activation', () => {
    vi.useFakeTimers()
    renderToaster()
    act(() => {
      notifications.success('notifications.builder.added_to_cart', {
        session: null,
        action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
      })
    })
    flushToasts()
    const action = screen.getByRole('link', { name: 'Открыть корзину' })
    expect(action.getAttribute('href')).toBe('/cart')
    fireEvent.click(action)
    expect(notifications.getVisible()[0].phase).toBe('exiting')
    act(() => { vi.advanceTimersByTime(NOTIFICATION_EXIT_MS + 50) })
    expect(cards()).toHaveLength(0)
  })

  it('offers the saved-builds action for a saved build', () => {
    vi.useFakeTimers()
    renderToaster()
    act(() => {
      notifications.success('notifications.builder.saved', {
        session: null,
        action: { labelKey: 'notifications.actions.open_saved_builds', to: '/builds' },
      })
    })
    flushToasts()
    const action = screen.getByRole('link', { name: 'Мои сборки' })
    expect(action.getAttribute('href')).toBe('/builds')
  })

  it('dismisses a hovered card on its five-second deadline', () => {
    vi.useFakeTimers()
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', publicOptions) })
    flushToasts()
    expect(cards()).toHaveLength(1)

    // Hovering for the whole lifetime does not pause anything.
    fireEvent.mouseEnter(cards()[0])
    act(() => { vi.advanceTimersByTime(NOTIFICATION_DURATION_MS) })

    expect(notifications.getVisible()[0].phase).toBe('exiting')
    act(() => { vi.advanceTimersByTime(NOTIFICATION_EXIT_MS + 50) })
    expect(cards()).toHaveLength(0)
  })

  it('dismisses a focused card on its five-second deadline', () => {
    vi.useFakeTimers()
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', publicOptions) })
    flushToasts()
    const close = screen.getByRole('button', { name: 'Закрыть уведомление' })

    act(() => { close.focus() })
    expect(document.activeElement).toBe(close)
    act(() => { vi.advanceTimersByTime(NOTIFICATION_DURATION_MS) })

    expect(notifications.getVisible()[0].phase).toBe('exiting')
    act(() => { vi.advanceTimersByTime(NOTIFICATION_EXIT_MS + 50) })
    expect(cards()).toHaveLength(0)
  })

  it('mounts at most three cards and keeps the rest queued', async () => {
    renderToaster()
    act(() => {
      for (const key of ['a', 'b', 'c', 'd']) notifications.success(`notifications.${key}`, publicOptions)
    })
    await waitFor(() => expect(cards()).toHaveLength(3))
    // The three oldest notifications are the mounted ones, the newest waits.
    expect(cards().map((card) => card.querySelector('.pc-notification__message')?.textContent).sort())
      .toEqual(['notifications.a', 'notifications.b', 'notifications.c'])
    expect(notifications.getVisible()).toHaveLength(3)
    // The fourth one is queued, not mounted:
    expect(cards().map((card) => card.querySelector('.pc-notification__message')?.textContent))
      .not.toContain('notifications.d')
  })

  it('keeps the remaining time after a language switch instead of restarting it', async () => {
    const { i18n } = await import('../../i18n')
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', privateOptions()) })
    await waitFor(() => expect(cards()).toHaveLength(1))
    const remaining = notifications.getVisible()[0].remainingMs

    await act(async () => { await i18n.changeLanguage('en') })
    expect(messageOf()).toBe('Product added to cart')
    // Same notification, same deadline: only the text changed. The frames between
    // the two reads are consumed, but nothing is handed back by a restart.
    const afterSwitch = notifications.getVisible()[0].remainingMs
    expect(afterSwitch).toBeLessThanOrEqual(remaining)
    expect(remaining - afterSwitch).toBeLessThan(500)

    await act(async () => { await i18n.changeLanguage('ru') })
  })

  it('tears the notification subsystem down when the toaster unmounts', () => {
    vi.useFakeTimers()
    const { unmount } = renderToaster()
    act(() => { notifications.success('notifications.cart.product_added', publicOptions) })
    flushToasts()
    expect(cards()).toHaveLength(1)

    unmount()

    // Records and rendered toasts are gone. (Sonner still has its own deferred
    // state flush, so the subsystem's own timer count is asserted on the
    // lifecycle, where no renderer is mounted.)
    expect(notifications.getVisible()).toHaveLength(0)
    expect(cards()).toHaveLength(0)
    // Nothing is resurrected by the pending Sonner flush either.
    act(() => { vi.advanceTimersByTime(1000) })
    expect(notifications.getVisible()).toHaveLength(0)
    expect(cards()).toHaveLength(0)
  })
})
