import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '../test-utils'
import { useOrderConfirmation } from './useOrderConfirmation'
import { OrderSuccessModal } from '../components/OrderSuccessModal'
import { currentSessionIdentity, useAccountStore } from '../stores/accountStore'
import type { Order } from '../stores/cartStore'
import i18n from '../i18n'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const dialog = () => screen.queryByRole('dialog')

const account = (id: string) => ({ account: { id, email: `${id}@example.test`, username: id, displayName: id, avatar: '', createdAt: 0 } })

const order = (overrides: Partial<Order> = {}): Order => ({
  id: 42, ownerId: '42', timestamp: 0, total: 89990, itemCount: 2, items: [], ...overrides,
})

/** The way both pages use the hook: one confirmed purchase and one dialog. */
function PurchaseHost({ next = order() }: { next?: Order }) {
  const confirmation = useOrderConfirmation()
  return (
    <>
      <button type="button" onClick={() => confirmation.confirm(next, currentSessionIdentity())}>купить</button>
      <OrderSuccessModal order={confirmation.order} onClose={confirmation.close} />
    </>
  )
}

const signIn = (id = '42') => useAccountStore.setState({ accounts: { [id]: account(id) }, activeAccountId: id })
const signOut = () => useAccountStore.setState({ accounts: {}, activeAccountId: null })

beforeEach(() => {
  cleanup()
  signIn()
  document.cookie = 'csrf_token=test; path=/'
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  signOut()
  document.cookie = 'csrf_token=; Max-Age=0; path=/'
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('useOrderConfirmation', () => {
  it('shows the confirmed server order to the session that started the purchase', async () => {
    render(<PurchaseHost />)
    expect(dialog()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(screen.getByText(/#000042/)).toBeTruthy()
    expect(screen.getByText(/на 2 товара/)).toBeTruthy()
  })

  it('closing ends the confirmation without requesting anything', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<PurchaseHost />)

    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть' }))

    await waitFor(() => expect(dialog()).toBeNull())
    // Closing never creates, cancels or repeats an order.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('replaces an earlier confirmation with the newest purchase', async () => {
    const { rerender } = render(<PurchaseHost />)
    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByText(/#000042/)).toBeTruthy()

    rerender(<PurchaseHost next={order({ id: 7, itemCount: 1, total: 100 })} />)
    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByText(/#000007/)).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('never shows the order to another account', async () => {
    render(<PurchaseHost />)
    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    act(() => signIn('99'))
    await waitFor(() => expect(dialog()).toBeNull())
  })

  it('drops the confirmation when the same account signs in again', async () => {
    // The account id alone cannot tell two logins apart: the session generation
    // changes on logout, so a confirmation captured before it is stale even though
    // the account id comes back unchanged afterwards.
    vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'Logged out' })))
    render(<PurchaseHost />)
    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    await act(async () => { await useAccountStore.getState().logout() })
    await waitFor(() => expect(dialog()).toBeNull())

    // The same account returns: the earlier confirmation must not resurrect.
    act(() => signIn('42'))
    await waitFor(() => expect(dialog()).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'купить' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })
})
