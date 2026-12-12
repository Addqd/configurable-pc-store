import { create } from 'zustand'
import { clearPrivateQueryCache } from '../api/queryClient'
import { ApiError, onSessionExpired, refreshSession, setAccessToken, waitForRefresh } from '../api/transport'
import {
  registerApiV1AuthRegisterPost, loginApiV1AuthLoginPost, getMeApiV1AuthMeGet,
  logoutApiV1AuthLogoutPost, updateProfileApiV1AuthProfilePatch,
  changePasswordApiV1AuthPasswordPatch, deleteAccountApiV1AuthDelete,
} from '../api/generated/client'
import type { UserOut } from '../api/generated/model'

export interface Account {
  id: string
  email: string
  username: string
  displayName: string
  avatar: string
  createdAt: number
}
export type AccountResult = { success: true } | { success: false; error: string }
/**
 * Result of a session restore attempt:
 * `authenticated` — a session is (or already was) in place;
 * `guest` — the visitor provably has no session;
 * `unavailable` — the server could not answer (network/5xx), so nothing is known.
 */
export type RestoreOutcome = 'authenticated' | 'guest' | 'unavailable'
/**
 * How far the answer to "is somebody signed in?" has progressed.
 *
 * The session lives in an HTTP-only refresh cookie, so the first paint cannot know
 * whether a visitor is signed in. `restoring` is therefore the only honest starting
 * state: it is neither a confirmed account nor a confirmed guest, and nothing may be
 * rendered from it. `unavailable` is the same kind of "not known yet" state after a
 * failed verification, while `guest` and `authenticated` are definitive answers.
 */
export type SessionPhase = 'restoring' | 'authenticated' | 'guest' | 'unavailable'
/**
 * Read-only identity of one authenticated session.
 *
 * The account id alone cannot tell two logins of the same account apart, so the
 * internal session `epoch` (already bumped by every `clearSession()`) is exposed
 * as a generation counter. A result captured in one session is only accepted
 * while both values are still current.
 */
export interface SessionIdentity {
  accountId: string | null
  generation: number
}

type AccountRecord = { account: Account; password?: { salt: string; hash: string } }
type AccountState = {
  accounts: Record<string, AccountRecord>
  activeAccountId: string | null
  /** Resolution state of the session; `restoring` until an answer exists. */
  sessionPhase: SessionPhase
  restore: () => Promise<RestoreOutcome>
  register: (email: string, username: string, displayName: string, password: string) => Promise<AccountResult>
  login: (identifier: string, password: string) => Promise<AccountResult>
  logout: () => Promise<void>
  updateProfile: (updates: Partial<Pick<Account, 'displayName' | 'email' | 'username'>>) => Promise<AccountResult>
  setAvatar: (avatar: string) => Promise<boolean>
  changePassword: (current: string, next: string) => Promise<AccountResult>
  deleteAccount: () => Promise<boolean>
}

export const selectActiveAccount = (state: AccountState): Account | null =>
  state.activeAccountId ? state.accounts[state.activeAccountId]?.account ?? null : null
export const selectIsAuthenticated = (state: AccountState): boolean => selectActiveAccount(state) !== null
/**
 * The single answer every consumer renders from.
 *
 * A verified account always wins over the recorded phase, so a login, a profile
 * update or a page that already held an account can never be reported as a guest or
 * as "still restoring".
 */
export const selectSessionPhase = (state: AccountState): SessionPhase =>
  selectActiveAccount(state) ? 'authenticated' : state.sessionPhase

const failure = (error: string): AccountResult => ({ success: false, error })
const errorMessage = (error: unknown) => error instanceof ApiError && error.status === 409
  ? 'Email или имя пользователя уже заняты'
  : error instanceof ApiError && error.status === 401
    ? 'Неверный email/имя пользователя или пароль'
    : 'Не удалось выполнить запрос. Попробуйте ещё раз.'
let epoch = 0
let restorePromise: Promise<RestoreOutcome> | null = null
let logoutPromise: Promise<void> | null = null
let authQueue: Promise<void> = Promise.resolve()
let authReloadRequested = false

/**
 * Reload the page once after a *successful* authentication change.
 *
 * Login, registration with its automatic login and logout all replace the
 * session that every cached query and every mounted page were built from, so the
 * page is reloaded once instead of patching each consumer. The flag is reset by
 * the session changes themselves (`acceptUser` / `clearSession`), so a change
 * that finished cannot queue a second reload and a reload cannot loop. Failed
 * operations never reach this helper.
 */
export function reloadAfterAuthChange(): void {
  if (authReloadRequested) return
  authReloadRequested = true
  window.location.reload()
}

function serializeAuth<T>(operation: () => Promise<T>): Promise<T> {
  const result = authQueue.then(operation, operation)
  authQueue = result.then(() => undefined, () => undefined)
  return result
}

function convert(user: UserOut): Account {
  return {
    id: String(user.id), email: user.email, username: user.username, displayName: user.display_name,
    avatar: user.avatar_url ?? '', createdAt: user.created_at ? Date.parse(user.created_at) : 0,
  }
}

/**
 * Ends the local session. Only authenticated data is dropped: public catalog
 * queries keep their data and in-flight requests for anonymous visitors.
 */
function clearSession() {
  epoch += 1
  authReloadRequested = false
  setAccessToken(null)
  clearPrivateQueryCache()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
}

function acceptUser(user: UserOut) {
  const account = convert(user)
  authReloadRequested = false
  useAccountStore.setState({
    accounts: { [account.id]: { account } },
    activeAccountId: account.id,
    sessionPhase: 'authenticated',
  })
}

/**
 * Identity of the session that is current right now.
 *
 * Callers capture it before starting an asynchronous operation and validate it
 * against this function when the answer arrives, so a delayed result can never be
 * reported to a different account — or to a later login of the same account.
 * No token, credential or other authentication detail is exposed.
 */
export function currentSessionIdentity(): SessionIdentity {
  return { accountId: useAccountStore.getState().activeAccountId ?? null, generation: epoch }
}

/**
 * Whether a session captured before an asynchronous operation is still the one
 * that is active now.
 *
 * Both values have to match: the account alone cannot tell two logins of the same
 * account apart, so a logout followed by a login into the same account makes every
 * older capture stale. Compare the full identity, never the account id alone.
 */
export function isCurrentSession(captured: SessionIdentity): boolean {
  const current = currentSessionIdentity()

  return (
    captured.accountId === current.accountId &&
    captured.generation === current.generation
  )
}

export const useAccountStore = create<AccountState>()((_set, get) => ({
  accounts: {}, activeAccountId: null, sessionPhase: 'restoring',
  restore: async () => {
    if (restorePromise) return restorePromise
    // A verified account is already in memory: the cookie was exchanged for its
    // access token, so asking again would put a working session at risk for nothing.
    if (selectActiveAccount(get())) return 'authenticated'
    const version = epoch
    const pending = (async (): Promise<RestoreOutcome> => {
      try {
        // `null` means the visitor simply has no session cookie: stay a guest and
        // leave public queries alone instead of treating it as an expired session.
        const restored = await refreshSession()
        if (restored === null) {
          if (version === epoch) useAccountStore.setState({ sessionPhase: 'guest' })
          return 'guest'
        }
        const user = await getMeApiV1AuthMeGet()
        if (version !== epoch) return selectActiveAccount(get()) ? 'authenticated' : 'guest'
        acceptUser(user)
        return 'authenticated'
      } catch (error) {
        // Only a confirmed rejection ends the session. A network failure or a 5xx
        // says nothing about the credential, so the session must survive it.
        const rejected = error instanceof ApiError && (error.status === 401 || error.status === 403)
        // A concurrent login or logout already answered the question; its phase is
        // the current one and must not be overwritten by this late failure.
        if (version === epoch) {
          if (rejected) clearSession()
          else useAccountStore.setState({ sessionPhase: 'unavailable' })
        }
        return rejected ? 'guest' : 'unavailable'
      }
    })()
    restorePromise = pending
    try { return await pending } finally { if (restorePromise === pending) restorePromise = null }
  },
  register: async (email, username, displayName, password) => {
    const version = epoch
    try {
      await registerApiV1AuthRegisterPost({ email, username, display_name: displayName, password })
      if (version !== epoch) return failure('Аккаунт создан, но сессия изменилась. Войдите вручную.')
      const result = await get().login(username, password)
      return result.success ? result : failure('Аккаунт создан, но войти не удалось. Попробуйте войти позже.')
    } catch (error) { return failure(errorMessage(error)) }
  },
  login: async (identifier, password) => {
    clearSession()
    const version = epoch
    return serializeAuth(async () => { try {
      await waitForRefresh()
      if (version !== epoch) return failure('Сессия изменилась')
      const tokens = await loginApiV1AuthLoginPost({ email_or_username: identifier, password })
      if (version !== epoch) return failure('Сессия изменилась')
      setAccessToken(tokens.access_token)
      const user = await getMeApiV1AuthMeGet()
      if (version !== epoch) return failure('Сессия изменилась')
      acceptUser(user)
      return { success: true }
    } catch (error) {
      if (version === epoch) clearSession()
      return failure(errorMessage(error))
    } })
  },
  logout: async () => {
    if (logoutPromise) return logoutPromise
    const version = epoch
    const pending = serializeAuth(async () => {
      await waitForRefresh()
      if (version !== epoch) throw new ApiError(401)
      await logoutApiV1AuthLogoutPost()
      if (version === epoch) clearSession()
    })
    logoutPromise = pending
    try { await pending } finally { if (logoutPromise === pending) logoutPromise = null }
  },
  updateProfile: async (updates) => {
    const version = epoch
    try {
      const user = await updateProfileApiV1AuthProfilePatch({
        display_name: updates.displayName, email: updates.email, username: updates.username,
      })
      if (version !== epoch) return failure('Сессия изменилась')
      acceptUser(user)
      return { success: true }
    } catch (error) { return failure(errorMessage(error)) }
  },
  setAvatar: async (avatar) => {
    const version = epoch
    try {
      const user = await updateProfileApiV1AuthProfilePatch({ avatar_url: avatar })
      if (version !== epoch) return false
      acceptUser(user)
      return true
    } catch { return false }
  },
  changePassword: async (current, next) => {
    const version = epoch
    try {
      await changePasswordApiV1AuthPasswordPatch({ old_password: current, new_password: next })
      if (version !== epoch) return failure('Сессия изменилась')
      clearSession()
      return { success: true }
    } catch (error) { return failure(errorMessage(error)) }
  },
  deleteAccount: async () => {
    try { await deleteAccountApiV1AuthDelete(); clearSession(); return true }
    catch { return false }
  },
}))

onSessionExpired(clearSession)
