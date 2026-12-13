import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, StrictMode, useEffect } from 'react'
import { cleanup } from '@testing-library/react'
import { selectActiveAccount, selectSessionPhase, useAccountStore } from './accountStore'
import { apiFetch, setAccessToken } from '../api/transport'
import { queryClient } from '../api/queryClient'
import { render } from '../test-utils'

const user = { id: 12, email: 'person@example.test', username: 'person', display_name: 'Person', avatar_url: null }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

describe('server account session', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: {}, activeAccountId: null })
    document.cookie = 'csrf_token=test; path=/'
  })
  afterEach(() => { vi.unstubAllGlobals(); queryClient.clear(); document.cookie = 'csrf_token=; Max-Age=0; path=/' })

  it('logs in through the backend and fetches the authenticated user', async () => {
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/login')) return json({ access_token: 'access', token_type: 'bearer' })
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer access')
      return json(user)
    })
    vi.stubGlobal('fetch', mock)
    expect((await useAccountStore.getState().login('person', 'password')).success).toBe(true)
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it('does not create a local session when login fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'invalid' }, 401)))
    expect((await useAccountStore.getState().login('person', 'wrong')).success).toBe(false)
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('keeps the profile unchanged when the server rejects an update', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'conflict' }, 409)))
    expect((await useAccountStore.getState().updateProfile({ displayName: 'Changed' })).success).toBe(false)
    expect(selectActiveAccount(useAccountStore.getState())?.displayName).toBe('Person')
  })

  it('retains the session when server logout fails, so it cannot appear revoked', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'unavailable' }, 503)))
    await expect(useAccountStore.getState().logout()).rejects.toMatchObject({ status: 503 })
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
  })

  it('only reports a successful logout after the server accepts it', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('test')
      return json({ detail: 'Logged out' })
    })
    vi.stubGlobal('fetch', mock)
    await useAccountStore.getState().logout()
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('does not let an older login overwrite a later account session', async () => {
    let finishFirst!: (response: Response) => void
    let loginCount = 0
    const mock = vi.fn(async (url: string) => {
      if (url.endsWith('/login')) {
        loginCount += 1
        if (loginCount === 1) return new Promise<Response>(resolve => { finishFirst = resolve })
        return json({ access_token: 'new', token_type: 'bearer' })
      }
      return json(user)
    })
    vi.stubGlobal('fetch', mock)
    const first = useAccountStore.getState().login('first', 'password')
    await vi.waitFor(() => expect(loginCount).toBe(1))
    const second = useAccountStore.getState().login('second', 'password')
    expect(loginCount).toBe(1)
    finishFirst(json({ access_token: 'old', token_type: 'bearer' }))
    expect((await first).success).toBe(false)
    expect((await second).success).toBe(true)
    expect(loginCount).toBe(2)
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
  })

  it('clears private session state when refresh is rejected', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken('expired')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'expired' }, 401)))
    await expect(apiFetch('/api/v1/cart', {})).rejects.toBeTruthy()
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('clears account and cached private data after password change', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken('old-access')
    queryClient.setQueryData(['/api/v1/cart'], { items: ['private'] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'Password changed' })))
    expect((await useAccountStore.getState().changePassword('old-password', 'new-password')).success).toBe(true)
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
    expect(queryClient.getQueryData(['/api/v1/cart'])).toBeUndefined()
  })

  it('retains the current session when password change is rejected', async () => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'wrong' }, 400)))
    expect((await useAccountStore.getState().changePassword('wrong', 'new-password')).success).toBe(false)
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
  })

  it.each(['logout', 'switch'] as const)('does not report a stale password change after %s', async (action) => {
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken(null)
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/password')) return new Promise<Response>(resolve => { finish = resolve })
      if (url.endsWith('/logout')) return json({ detail: 'Logged out' })
      if (url.endsWith('/login')) return json({ access_token: 'new', token_type: 'bearer' })
      return json({ ...user, id: 42 })
    }))
    const change = useAccountStore.getState().changePassword('old-password', 'new-password')
    await vi.waitFor(() => expect(finish).toBeDefined())
    if (action === 'logout') await useAccountStore.getState().logout()
    else expect((await useAccountStore.getState().login('other', 'password')).success).toBe(true)
    if (action === 'switch') queryClient.setQueryData(['/api/v1/cart'], 'new-user-private')
    finish(json({ detail: 'Password changed' }))
    expect((await change).success).toBe(false)
    expect(selectActiveAccount(useAccountStore.getState())?.id ?? null).toBe(action === 'switch' ? '42' : null)
    if (action === 'switch') expect(queryClient.getQueryData(['/api/v1/cart'])).toBe('new-user-private')
  })

  it('treats a missing session cookie as a guest state and keeps public cache', async () => {
    document.cookie = 'csrf_token=; Max-Age=0; path=/'
    setAccessToken(null)
    queryClient.setQueryData(['/api/v1/products'], { items: [1] })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(useAccountStore.getState().restore()).resolves.toBe('guest')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
    expect(queryClient.getQueryData(['/api/v1/products'])).toEqual({ items: [1] })
  })

  it('drops only private cached data when a stale session is rejected', async () => {
    document.cookie = 'csrf_token=stale; path=/'
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken('expired')
    queryClient.setQueryData(['/api/v1/cart'], { items: ['private'] })
    queryClient.setQueryData(['/api/v1/products'], { items: [1] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'expired' }, 401)))
    await expect(apiFetch('/api/v1/cart', {})).rejects.toBeTruthy()
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
    expect(queryClient.getQueryData(['/api/v1/cart'])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/products'])).toEqual({ items: [1] })
  })

  it('does not refresh an existing session when a page requests a restore', async () => {
    document.cookie = 'csrf_token=valid; path=/'
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken('valid-access')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(useAccountStore.getState().restore()).resolves.toBe('authenticated')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
  })

  it.each([
    ['a 503 answer', () => vi.fn().mockResolvedValue(json({ detail: 'unavailable' }, 503))],
    ['a network failure', () => vi.fn().mockRejectedValue(new TypeError('network disconnected'))],
  ])('keeps the session and private cache on %s during a restore', async (_name, makeMock) => {
    document.cookie = 'csrf_token=valid; path=/'
    useAccountStore.setState({ accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } }, activeAccountId: '12' })
    setAccessToken('valid-access')
    queryClient.setQueryData(['/api/v1/cart'], { items: ['private'] })
    vi.stubGlobal('fetch', makeMock())

    await expect(useAccountStore.getState().restore()).resolves.toBe('authenticated')

    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
    expect(queryClient.getQueryData(['/api/v1/cart'])).toEqual({ items: ['private'] })
  })

  it.each([
    ['a 503 answer', 503],
    ['a network failure', 0],
  ])('reports an initial restore as unavailable after %s without clearing public data', async (_name, status) => {
    document.cookie = 'csrf_token=valid; path=/'
    setAccessToken(null)
    queryClient.setQueryData(['/api/v1/products'], { items: [1] })
    const fetchMock = status === 0
      ? vi.fn().mockRejectedValue(new TypeError('network disconnected'))
      : vi.fn().mockResolvedValue(json({ detail: 'unavailable' }, status))
    vi.stubGlobal('fetch', fetchMock)

    await expect(useAccountStore.getState().restore()).resolves.toBe('unavailable')

    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
    expect(queryClient.getQueryData(['/api/v1/products'])).toEqual({ items: [1] })
  })

  it.each([401, 403])('treats a %s refresh rejection as a guest session', async (status) => {
    document.cookie = 'csrf_token=stale; path=/'
    setAccessToken(null)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'rejected' }, status)))

    await expect(useAccountStore.getState().restore()).resolves.toBe('guest')

    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })
})

/**
 * The phase the header renders from.
 *
 * `restoring` is the honest initial state (the cookie has not been exchanged yet), so
 * "no account" alone can never be read as "guest". Every path that produces a
 * definitive answer — restore, login, logout, session expiry — has to record it.
 */
describe('session resolution phase', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
    document.cookie = 'csrf_token=test; path=/'
  })
  afterEach(() => { vi.unstubAllGlobals(); queryClient.clear(); document.cookie = 'csrf_token=; Max-Age=0; path=/' })

  it('starts unresolved, which is neither a guest nor an account', () => {
    expect(selectSessionPhase(useAccountStore.getState())).toBe('restoring')
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('records a confirmed guest when the visitor has no session cookie', async () => {
    document.cookie = 'csrf_token=; Max-Age=0; path=/'
    setAccessToken(null)
    vi.stubGlobal('fetch', vi.fn())

    await expect(useAccountStore.getState().restore()).resolves.toBe('guest')

    expect(selectSessionPhase(useAccountStore.getState())).toBe('guest')
  })

  it('records a restored session as authenticated', async () => {
    setAccessToken(null)
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/auth/refresh') ? json({ access_token: 'access', token_type: 'bearer' }) : json(user)))

    await expect(useAccountStore.getState().restore()).resolves.toBe('authenticated')

    expect(selectSessionPhase(useAccountStore.getState())).toBe('authenticated')
  })

  it('keeps a failed verification distinct from a confirmed guest', async () => {
    setAccessToken(null)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'unavailable' }, 503)))

    await expect(useAccountStore.getState().restore()).resolves.toBe('unavailable')

    expect(selectSessionPhase(useAccountStore.getState())).toBe('unavailable')
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('records a successful login and a completed logout', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) return json({ access_token: 'access', token_type: 'bearer' })
      if (url.endsWith('/auth/logout')) return json({ detail: 'Logged out' })
      return json(user)
    }))

    expect((await useAccountStore.getState().login('person', 'password')).success).toBe(true)
    expect(selectSessionPhase(useAccountStore.getState())).toBe('authenticated')

    await useAccountStore.getState().logout()
    expect(selectSessionPhase(useAccountStore.getState())).toBe('guest')
  })

  it('lets a verified account win over a stale restoring phase', () => {
    useAccountStore.setState({
      accounts: { '12': { account: { id: '12', email: user.email, username: user.username, displayName: 'Person', avatar: '', createdAt: 0 } } },
      activeAccountId: '12',
      sessionPhase: 'restoring',
    })

    expect(selectSessionPhase(useAccountStore.getState())).toBe('authenticated')
  })

  it('does not let a late restore answer overwrite a newer signed-in session', async () => {
    let finishRefresh!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) return new Promise<Response>(resolve => { finishRefresh = resolve })
      if (url.endsWith('/auth/login')) return json({ access_token: 'access', token_type: 'bearer' })
      return json(user)
    }))

    const restoring = useAccountStore.getState().restore()
    await vi.waitFor(() => expect(finishRefresh).toBeDefined())
    // A newer login starts while the restore is still waiting for its answer.
    const login = useAccountStore.getState().login('person', 'password')
    finishRefresh(json({ detail: 'unavailable' }, 503))

    expect(await restoring).toBe('unavailable')
    expect((await login).success).toBe(true)
    // The stale failure belongs to the older session and is discarded.
    expect(selectSessionPhase(useAccountStore.getState())).toBe('authenticated')
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
  })

  it('does not let a late restore sign the visitor back in after a logout', async () => {
    let finishMe!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) return json({ access_token: 'access', token_type: 'bearer' })
      if (url.endsWith('/auth/me')) return new Promise<Response>(resolve => { finishMe = resolve })
      return json({ detail: 'Logged out' })
    }))

    const restoring = useAccountStore.getState().restore()
    await vi.waitFor(() => expect(finishMe).toBeDefined())
    await useAccountStore.getState().logout()
    expect(selectSessionPhase(useAccountStore.getState())).toBe('guest')

    finishMe(json(user))

    // The late answer of the closed session can never re-open it.
    expect(await restoring).not.toBe('authenticated')
    expect(selectSessionPhase(useAccountStore.getState())).toBe('guest')
    expect(selectActiveAccount(useAccountStore.getState())).toBeNull()
  })

  it('restores the session once under React StrictMode and ends in one status', async () => {
    const refresh = vi.fn(async () => json({ access_token: 'access', token_type: 'bearer' }))
    const me = vi.fn(async () => json(user))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/refresh') ? refresh() : me()))

    function RestoreProbe() {
      useEffect(() => { void useAccountStore.getState().restore() }, [])
      return null
    }
    render(createElement(StrictMode, null, createElement(RestoreProbe)))

    await vi.waitFor(() => expect(selectSessionPhase(useAccountStore.getState())).toBe('authenticated'))
    // The second StrictMode effect returns the in-flight restore instead of
    // issuing another refresh request.
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(me).toHaveBeenCalledTimes(1)
    expect(selectActiveAccount(useAccountStore.getState())?.id).toBe('12')
    cleanup()
  })
})

/**
 * The status a fresh page load starts from.
 *
 * The session lives in an HTTP-only cookie, so the first render cannot know whether
 * somebody is signed in. Starting at `guest` is what flashed the guest avatar at a
 * signed-in visitor, so the store's own initial value has to stay `restoring`.
 * A fresh module instance is imported because every other test seeds the store first.
 */
describe('initial session status', () => {
  it('starts in the restoring status instead of a confirmed guest', async () => {
    vi.resetModules()
    const fresh = await import('./accountStore')

    expect(fresh.useAccountStore.getState().sessionPhase).toBe('restoring')
    expect(fresh.selectSessionPhase(fresh.useAccountStore.getState())).toBe('restoring')
    expect(fresh.selectActiveAccount(fresh.useAccountStore.getState())).toBeNull()
  })
})
