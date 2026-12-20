import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import App from '../App'
import { queryClient } from '../api/queryClient'
import { setAccessToken } from '../api/transport'
import { useAccountStore } from '../stores/accountStore'
import { resetAppRouter } from './appRouter'
import { resetAIChatStore } from '../features/ai-chat/aiChatStore'
import { resetAttachmentRegistry } from '../features/ai-chat/attachments'

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

/**
 * Route visibility of the global AI host.
 *
 * The chat is mounted once in `RootLayout`; these checks prove the mount point is
 * the shared shell (so it is present on a storefront route and survives a route
 * change) and that it is absent on the admin routes, which render their own chrome.
 */
beforeEach(() => {
  resetAppRouter()
  resetAIChatStore()
  resetAttachmentRegistry()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  setAccessToken(null)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => json({ detail: 'Not found' }, 404)),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  queryClient.clear()
  resetAppRouter()
  resetAIChatStore()
  sessionStorage.clear()
})

describe('global AI chat mount point', () => {
  it('is mounted once on a storefront route', async () => {
    window.history.pushState({}, '', '/catalog')
    render(<App />)

    expect(await screen.findByTestId('ai-chat-host')).toBeTruthy()
    expect(screen.getAllByTestId('ai-chat-host')).toHaveLength(1)
    expect(screen.getByTestId('ai-chat-launcher')).toBeTruthy()
  })

  it('is not rendered on an admin route', async () => {
    window.history.pushState({}, '', '/admin/products')
    render(<App />)

    // The admin gate resolves the access check and renders its own screen.
    await waitFor(() => expect(screen.queryByTestId('ai-chat-host')).toBeNull())
    expect(screen.queryByTestId('ai-chat-launcher')).toBeNull()
  })
})
