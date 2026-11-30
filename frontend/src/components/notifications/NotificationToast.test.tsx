import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { Toaster } from '../ui/sonner'
import { NOTIFICATION_DURATION_MS, notifications } from '../../lib/notifications'

/**
 * Rendered presentation of the shared notification.
 *
 * The timing itself is asserted in `lib/notifications.test.ts`; here the card is
 * mounted through the one global Toaster to prove what a user actually sees:
 * variant icon, localized message, accessible role, close button, progress bar
 * and the three-card limit.
 */

const renderToaster = () => render(
  <MemoryRouter>
    <Toaster />
  </MemoryRouter>,
)

const cards = () => screen.queryAllByTestId('pc-notification')
const messageOf = (index = 0) => cards()[index].querySelector('.pc-notification__message')?.textContent

afterEach(() => {
  cleanup()
  notifications.reset()
})

describe('NotificationToast', () => {
  it('renders a localized success message with its variant', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(messageOf()).toBe('Товар добавлен в корзину')
    expect(cards()[0].getAttribute('data-variant')).toBe('success')
    expect(cards()[0].className).toContain('pc-notification--success')
    // Non-error notifications are announced politely, without stealing focus.
    expect(cards()[0].getAttribute('role')).toBe('status')
  })

  it('announces an error assertively and keeps the message readable', async () => {
    renderToaster()
    act(() => { notifications.error('notifications.builder.save_failed') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(cards()[0].getAttribute('role')).toBe('alert')
    expect(messageOf()).toBe('Не удалось сохранить сборку')
  })

  it('renders the information and warning variants', async () => {
    renderToaster()
    act(() => {
      notifications.info('notifications.clipboard.article_copied')
      notifications.warning('notifications.cart.quantity_failed')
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

  it('shows the countdown bar at (almost) full width right after appearance', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    const bar = screen.getByTestId('pc-notification-progress')
    const scale = Number(/scaleX\(([\d.]+)\)/.exec(bar.style.transform)?.[1])
    // The card has been on screen for a frame or two, so the bar is still at the
    // very beginning of its five-second run.
    expect(scale).toBeGreaterThan(0.98)
    expect(scale).toBeLessThanOrEqual(1)
  })

  it('closes on the accessible close button without waiting for the countdown', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }))
    expect(notifications.getVisible()).toHaveLength(0)
  })

  it('offers the approved navigation action and dismisses on activation', async () => {
    renderToaster()
    act(() => {
      notifications.success('notifications.builder.added_to_cart', {
        action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
      })
    })
    await waitFor(() => expect(cards()).toHaveLength(1))
    const action = screen.getByRole('link', { name: 'Открыть корзину' })
    expect(action.getAttribute('href')).toBe('/cart')
    fireEvent.click(action)
    expect(notifications.getVisible()).toHaveLength(0)
  })

  it('pauses the countdown while the card is hovered', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    fireEvent.mouseEnter(cards()[0])
    expect(cards()[0].getAttribute('data-paused')).toBe('true')
    fireEvent.mouseLeave(cards()[0])
    expect(cards()[0].getAttribute('data-paused')).toBe('false')
  })

  it('pauses the countdown while keyboard focus is inside the card', async () => {
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    const close = screen.getByRole('button', { name: 'Закрыть уведомление' })
    act(() => { close.focus() })
    expect(cards()[0].getAttribute('data-paused')).toBe('true')
    act(() => { close.blur() })
    expect(cards()[0].getAttribute('data-paused')).toBe('false')
  })

  it('mounts at most three cards and keeps the rest queued', async () => {
    renderToaster()
    act(() => {
      for (const key of ['a', 'b', 'c', 'd']) notifications.success(`notifications.${key}`)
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

  it('removes the card when the shared lifecycle dismisses it', async () => {
    renderToaster()
    let id = ''
    act(() => { id = notifications.success('notifications.cart.product_added') as string })
    await waitFor(() => expect(cards()).toHaveLength(1))
    act(() => { notifications.dismiss(id) })
    await waitFor(() => expect(notifications.getVisible()).toHaveLength(0))
    expect(NOTIFICATION_DURATION_MS).toBe(5000)
  })

  it('keeps the countdown after a language switch instead of restarting it', async () => {
    const { i18n } = await import('../../i18n')
    renderToaster()
    act(() => { notifications.success('notifications.cart.product_added') })
    await waitFor(() => expect(cards()).toHaveLength(1))
    act(() => { notifications.setPause(notifications.getVisible()[0].id, 'hover', true) })
    const remaining = notifications.getVisible()[0].remainingMs

    await act(async () => { await i18n.changeLanguage('en') })
    expect(messageOf()).toBe('Product added to cart')
    // Same notification, same remaining time: only the text changed.
    expect(notifications.getVisible()[0].remainingMs).toBe(remaining)

    await act(async () => { await i18n.changeLanguage('ru') })
    act(() => { notifications.setPause(notifications.getVisible()[0].id, 'hover', false) })
  })
})
