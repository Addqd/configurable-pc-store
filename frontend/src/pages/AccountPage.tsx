import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import { useAccountStore, selectActiveAccount, currentSessionIdentity, isCurrentSession } from '../stores/accountStore'
import { notifications } from '../lib/notifications'
import { knownError } from '../i18n/format'
import { useGetOrdersApiV1CartOrdersGet, useGetProfileApiV1ProfileGet } from '../api/generated/client'
import { useUIStore } from '../stores/uiStore'
import placeholder from '../assets/placeholder.jpg'
import { FiCamera, FiAlertCircle, FiTrash2, FiShoppingCart, FiMessageSquare, FiEye, FiEyeOff, FiHeart } from 'react-icons/fi'
import { Link } from 'react-router'
import { AccountSkeleton, AccountStatValueSkeleton } from '../components/skeletons/StoreSkeletons'
import { isDraftDirty, normalizeText } from '../utils/draftComparison'
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard'

function PasswordField({ id, labelKey, value, onChange }: {
  id: string; labelKey: string; value: string; onChange: (value: string) => void
}) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm text-text-muted mb-1.5">{t(labelKey)}</label>
      <div className="relative">
        <input
          id={id} type={visible ? 'text' : 'password'} autoComplete={id === 'pwd-current' ? 'current-password' : 'new-password'}
          value={value} onChange={(e) => onChange(e.target.value)} placeholder="••••••••"
          className="w-full h-11 px-3 pr-10 rounded-lg border border-border text-sm text-text-primary bg-surface-2 placeholder-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary transition-all"
        />
        <button
          type="button" onClick={() => setVisible((v) => !v)}
          className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-3"
          aria-label={visible
            ? t('auth.hide_password', { label: t(labelKey) })
            : t('auth.show_password', { label: t(labelKey) })}
        >{visible ? <FiEye className="w-4 h-4" /> : <FiEyeOff className="w-4 h-4" />}</button>
      </div>
    </div>
  )
}

async function imageToAvatar(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    // A translation key, not a sentence: the caller displays it with `t()` so the
    // message follows the interface language.
    throw new Error('account.avatar_error_type')
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('account.avatar_error_size')
  const objectUrl = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('account.avatar_error_corrupt'))
      image.src = objectUrl
    })
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('account.avatar_error_process')
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    // The existing backend accepts avatar URLs up to 2048 characters.
    for (const size of [128, 96, 64, 48, 32, 24]) {
      canvas.width = size
      canvas.height = size
      context.drawImage(image,
        (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side,
        0, 0, size, size)
      for (const quality of [0.78, 0.55, 0.35]) {
        const data = canvas.toDataURL('image/jpeg', quality)
        if (data.length <= 2048) return data
      }
    }
    throw new Error('account.avatar_error_size')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/**
 * Error text kept in component state.
 *
 * Stored errors stay language-independent: either a translation key of this
 * application (`{ key }`) or the untranslated message a store or server returned
 * (`{ message }`). The visible wording is derived while rendering, so switching RU/EN
 * updates an error that is already on screen, and an unrecognized message is shown
 * exactly as it arrived.
 */
type ErrorRef = { key: string } | { message: string }

function AccountContent() {
  const { t } = useTranslation()
  const account = useAccountStore(selectActiveAccount)
  const updateProfile = useAccountStore((s) => s.updateProfile)
  const setAvatar = useAccountStore((s) => s.setAvatar)
  const changePassword = useAccountStore((s) => s.changePassword)
  const deleteAccount = useAccountStore((s) => s.deleteAccount)
  const openAuthModal = useUIStore((s) => s.openAuthModal)
  // One render-time translation for every stored error reference.
  const errorText = (error: ErrorRef | null) => error === null
    ? ''
    : 'key' in error ? t(error.key) : knownError(error.message)
  const orders = useGetOrdersApiV1CartOrdersGet({ query: { enabled: !!account, retry: false } })
  const profileStats = useGetProfileApiV1ProfileGet({ query: { enabled: !!account, retry: false } })
  const inputRef = useRef<HTMLInputElement>(null)
  const [profileDraft, setProfileDraft] = useState<{
    originalName: string; originalEmail: string; name: string; email: string
  } | null>(null)
  const [profileError, setProfileError] = useState<ErrorRef | null>(null)
  const [avatarError, setAvatarError] = useState<ErrorRef | null>(null)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [repeatPassword, setRepeatPassword] = useState('')
  const [passwordError, setPasswordError] = useState<ErrorRef | null>(null)
  const [changingPassword, setChangingPassword] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  /**
   * Whether leaving the page would lose work (#10).
   *
   * Two independent drafts: the profile fields, compared the way the save
   * normalizes them (a trimmed display name), and the password inputs, which are
   * only checked for being filled — their content is never compared, stored, logged
   * or passed to the guard.
   *
   * The guard hook runs before the «not signed in» branch so the hook order is
   * stable for every render of this component.
   */
  const profileDirty = profileDraft !== null && isDraftDirty(
    {
      name: normalizeText(profileDraft.originalName),
      email: normalizeText(profileDraft.originalEmail),
    },
    {
      name: normalizeText(profileDraft.name),
      email: normalizeText(profileDraft.email),
    },
  )
  const passwordDirty = currentPassword !== '' || newPassword !== '' || repeatPassword !== ''
  const { dialog: unsavedDialog } = useUnsavedChangesGuard(profileDirty || passwordDirty)

  if (!account) {
    return (
      <div className="pt-24 px-4 bg-surface-2">
        <div className="mx-auto w-full max-w-[1120px]">
          <BackButton className="mb-5" />
          <div className="max-w-md mx-auto w-full h-fit rounded-2xl border border-border bg-surface p-8 text-center shadow-[0_5px_24px_var(--color-shadow)]">
          <h1 className="text-2xl font-bold text-text-primary mb-2">{t('account.login_title')}</h1>
          <p className="text-text-muted mb-6">{t('account.login_desc')}</p>
          <button type="button" onClick={() => openAuthModal('login')}
            className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover">{t('account.login_btn')}</button>
          </div>
        </div>
      </div>
    )
  }

  const draft = profileDraft?.originalName === account.displayName && profileDraft.originalEmail === account.email
    ? profileDraft
    : { originalName: account.displayName, originalEmail: account.email, name: account.displayName, email: account.email }
  const { name, email } = draft

  const purchaseCount = orders.data?.length ?? '—'
  const reviewCount = typeof profileStats.data?.review_count === 'number' ? profileStats.data.review_count : '—'
  const favoriteCount = typeof profileStats.data?.favorite_count === 'number' ? profileStats.data.favorite_count : '—'

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // A duplicate submission must not be discarded silently.
    if (savingProfile) return
    setProfileError(null)
    // Session that starts the save: the confirmation cannot be reported to
    // another account, nor to a later login of this one.
    const session = currentSessionIdentity()
    const submitted = { name, email }
    setSavingProfile(true)
    try {
      const result = await updateProfile({ displayName: name, email })
      if (result.success) {
        // The confirmed server/account state becomes the new baseline, so the
        // profile stops counting as unsaved work.
        setProfileDraft({
          originalName: submitted.name,
          originalEmail: submitted.email,
          name: submitted.name,
          email: submitted.email,
        })
        notifications.success('notifications.account.saved', { session })
      } else {
        // The store answers with its own wording (e.g. a taken email). The raw message is
        // stored; `knownError()` maps the known ones to the language that is active when
        // the error is displayed, and leaves an unrecognized message untouched. The
        // shared notification reports the failure. The draft and the original baseline
        // stay exactly as they were.
        setProfileError({ message: result.error })
        notifications.error('notifications.account.save_failed', { session })
      }
    } finally {
      setSavingProfile(false)
    }
  }

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (changingPassword) return
    setPasswordError(null)
    if (newPassword !== repeatPassword) { setPasswordError({ key: 'account.passwords_mismatch' }); return }
    setChangingPassword(true)
    try {
      const result = await changePassword(currentPassword, newPassword)
      if (result.success) {
        setCurrentPassword(''); setNewPassword(''); setRepeatPassword('')
        // Changing a password ends the session by design, so this confirmation is
        // deliberately public: it carries no account data and must still be
        // readable after the session it belongs to is gone. Every
        // account-specific result stays bound to its session.
        notifications.success('notifications.account.password_changed', { session: null })
        openAuthModal('login')
      } else setPasswordError({ message: result.error })
    } catch { setPasswordError({ key: 'account.password_change_error' }) }
    finally { setChangingPassword(false) }
  }

  const changeAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setAvatarError(null)
    // Session that selected this file: neither the upload nor its confirmation may
    // cross into another session, including a later login of the same account.
    const session = currentSessionIdentity()
    try {
      const image = await imageToAvatar(file)

      if (!session.accountId || !isCurrentSession(session)) return

      const success = await setAvatar(image)

      // The participant may have changed while the profile request was in flight.
      if (!isCurrentSession(session)) return

      if (success) {
        notifications.success(
          'notifications.account.avatar_updated',
          { session },
        )
      } else {
        notifications.error(
          'notifications.account.avatar_update_failed',
          { session },
        )
      }
    } catch (error) {
      if (!isCurrentSession(session)) return

      // File type/size problems are form validation: they stay next to the control.
      // `imageToAvatar()` throws translation keys, so the key is stored and translated
      // while rendering; any other error keeps its own message.
      setAvatarError({ key: error instanceof Error ? error.message : 'account.avatar_error_load' })
    }
  }

  return (
    <div className="bg-surface-2 px-4 pt-24 pb-12">
      {unsavedDialog}
      <div className="max-w-[1120px] mx-auto space-y-5">
        <BackButton />
        <section className="rounded-xl border border-border bg-surface p-6 sm:p-8 shadow-[0_5px_24px_var(--color-shadow)]">
          <div className="flex flex-col lg:flex-row lg:items-center gap-6">
            <img src={account.avatar || placeholder} alt={account.displayName}
              onError={(e) => { e.currentTarget.src = placeholder }}
              className="w-36 h-36 rounded-full object-cover bg-surface-3 shrink-0" />
            <div className="flex-1 min-w-0">
              <h1 className="text-2xl font-bold text-text-primary mb-3">{t('account.title')}</h1>
              <p className="text-xl font-semibold text-text-primary">{account.displayName}</p>
              <p className="text-base text-text-muted mt-1 mb-4 break-all">{account.email}</p>
              <button type="button" onClick={() => inputRef.current?.click()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-border text-sm font-medium text-text-primary hover:bg-surface-3 hover:text-primary transition-colors">
                <FiCamera className="w-5 h-5" />{t('account.avatar')}
              </button>
              <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
                onChange={changeAvatar} aria-label={t('account.avatar_file')} />
              {avatarError && <p className="text-sm text-red-500 mt-2" role="alert">{errorText(avatarError)}</p>}
            </div>
            <div className="grid grid-cols-2 gap-4 w-full lg:w-auto lg:grid-cols-3">
              <Link to="/account/favorites" className="min-w-0 lg:w-[160px] rounded-xl border border-border bg-surface-2 p-5 hover:border-primary transition-colors">
                <span className="flex items-center justify-center w-14 h-14 mb-3 rounded-full bg-primary/10 text-primary"><FiHeart className="w-6 h-6" /></span>
                <span className="block text-sm text-text-muted mb-1">{t('account.favorites')}</span>
                {profileStats.isLoading
                  ? <AccountStatValueSkeleton />
                  : <strong className="block text-3xl text-text-primary">{favoriteCount}</strong>}
              </Link>
              <Link to="/account/orders" className="min-w-0 lg:w-[160px] rounded-xl border border-border bg-surface-2 p-5 hover:border-primary transition-colors">
                <span className="flex items-center justify-center w-14 h-14 mb-3 rounded-full bg-primary/10 text-primary"><FiShoppingCart className="w-6 h-6" /></span>
                <span className="block text-sm text-text-muted mb-1">{t('account.purchases')}</span>
                {orders.isLoading
                  ? <AccountStatValueSkeleton />
                  : <strong className="block text-3xl text-text-primary">{purchaseCount}</strong>}
              </Link>
              {/* The reviews counter opens the own-reviews page, exactly like the
                  favourites and purchases cards open theirs. */}
              <Link to="/account/reviews" className="min-w-0 lg:w-[160px] rounded-xl border border-border bg-surface-2 p-5 hover:border-primary transition-colors">
                <span className="flex items-center justify-center w-14 h-14 mb-3 rounded-full bg-primary/10 text-primary"><FiMessageSquare className="w-6 h-6" /></span>
                <span className="block text-sm text-text-muted mb-1">{t('account.reviews')}</span>
                {profileStats.isLoading
                  ? <AccountStatValueSkeleton />
                  : <strong className="block text-3xl text-text-primary">{reviewCount}</strong>}
              </Link>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-border bg-surface p-6 sm:p-8 shadow-[0_5px_24px_var(--color-shadow)]">
          <h2 className="text-2xl font-bold text-text-primary mb-5">{t('account.personal_data')}</h2>
          <form onSubmit={saveProfile}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 mb-5">
              <div>
                <label htmlFor="profile-name" className="block text-sm text-text-muted mb-2">{t('account.name')}</label>
                <input id="profile-name" type="text" value={name} onChange={(e) => setProfileDraft({ ...draft, name: e.target.value })}
                  className="w-full h-12 px-4 rounded-lg border border-border bg-surface-2 text-text-primary focus:outline-none focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label htmlFor="profile-email" className="block text-sm text-text-muted mb-2">{t('account.email')}</label>
                <input id="profile-email" type="email" value={email} onChange={(e) => setProfileDraft({ ...draft, email: e.target.value })}
                  className="w-full h-12 px-4 rounded-lg border border-border bg-surface-2 text-text-primary focus:outline-none focus:ring-2 focus:ring-primary" />
              </div>
            </div>
            {profileError && <p role="alert" className="text-sm text-red-500 mb-3 flex items-center gap-2"><FiAlertCircle />{errorText(profileError)}</p>}
            <button type="submit" className="rounded-lg px-7 py-3 bg-primary text-white dark:text-[#08090C] font-medium hover:bg-primary-hover transition-colors">{t('account.save_changes')}</button>
          </form>
        </section>

        <section className="rounded-xl border border-border bg-surface p-6 sm:p-8 shadow-[0_5px_24px_var(--color-shadow)]">
          <h2 className="text-2xl font-bold text-text-primary mb-5">{t('account.password')}</h2>
          <form onSubmit={savePassword}>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-5">
              <PasswordField id="pwd-current" labelKey="account.current_password" value={currentPassword} onChange={setCurrentPassword} />
              <PasswordField id="pwd-new" labelKey="account.new_password" value={newPassword} onChange={setNewPassword} />
              <PasswordField id="pwd-confirm" labelKey="account.repeat_new_password" value={repeatPassword} onChange={setRepeatPassword} />
            </div>
            {passwordError && <p role="alert" className="text-sm text-red-500 mb-3 flex items-center gap-2"><FiAlertCircle />{errorText(passwordError)}</p>}
            <button type="submit" disabled={changingPassword}
              className="rounded-lg px-7 py-3 bg-primary text-white dark:text-[#08090C] font-medium hover:bg-primary-hover disabled:opacity-50 transition-colors">{t('account.change_password')}</button>
          </form>
        </section>

        <section className="rounded-xl border border-red-400 bg-red-50/60 dark:bg-red-950/20 p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
            <div className="w-14 h-14 rounded-full bg-red-100 dark:bg-red-500/20 shrink-0 flex items-center justify-center">
              <FiTrash2 className="w-7 h-7 text-red-500" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-lg font-bold text-text-primary">{t('account.delete_profile')}</h2>
              <p className="text-sm text-text-muted mt-1">{t('account.delete_profile_desc')}</p>
            </div>
            {showDeleteConfirm ? (
              <div className="flex gap-2 flex-wrap">
                <button type="button" onClick={async () => { if (!await deleteAccount()) setProfileError({ key: 'common.load_error' }); setShowDeleteConfirm(false) }}
                  className="rounded-lg bg-red-600 text-white px-4 py-2.5 text-sm font-medium hover:bg-red-700">{t('account.delete_confirm')}</button>
                <button type="button" onClick={() => setShowDeleteConfirm(false)}
                  className="rounded-lg border border-border px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3">{t('account.delete_cancel')}</button>
              </div>
            ) : (
              <button type="button" onClick={() => setShowDeleteConfirm(true)}
                className="rounded-lg border border-red-500 px-5 py-2.5 text-sm font-medium text-red-500 hover:bg-red-100 dark:hover:bg-red-950/30">{t('account.delete_btn')}</button>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

export function AccountPage() {
  const { t } = useTranslation()
  const accountId = useAccountStore((state) => state.activeAccountId)
  // The session lives in an HTTP-only refresh cookie, so the first paint cannot
  // know whether a visitor is signed in. Until that answer arrives the profile is
  // a placeholder instead of a guest panel that a reload would flash at a member.
  const [session, setSession] = useState<'checking' | 'ready' | 'unavailable'>(
    () => (accountId ? 'ready' : 'checking'),
  )
  const check = useCallback(() => {
    // An authenticated session is already known: asking the server again on mount
    // would replace a working session for no reason.
    if (useAccountStore.getState().activeAccountId) return () => {}
    let active = true
    void useAccountStore.getState().restore().then((outcome) => {
      if (active) setSession(outcome === 'unavailable' ? 'unavailable' : 'ready')
    })
    return () => { active = false }
  }, [])
  useEffect(() => check(), [check])
  // A verified account always wins over a previous check result (login after a
  // failed restore, or a session restored while this page was open).
  if (accountId !== null && session !== 'ready') setSession('ready')
  const waitingForSession = session === 'checking' && accountId === null
  const sessionUnavailable = session === 'unavailable' && accountId === null
  return <StorefrontLayout>
    {waitingForSession
      ? <div className="bg-surface-2 px-4 pt-24 pb-12"><AccountSkeleton /></div>
      : sessionUnavailable
        ? <div className="bg-surface-2 px-4 pt-24">
          <div className="mx-auto w-full max-w-[1120px]">
            <BackButton className="mb-5" />
            <div className="mx-auto h-fit w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-[0_5px_24px_var(--color-shadow)]">
              <p role="alert" className="mb-6 text-text-muted">{t('common.load_error')}</p>
              <button type="button" onClick={() => { setSession('checking'); check() }}
                className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('common.retry')}</button>
            </div>
          </div>
        </div>
        : <AccountContent key={accountId ?? 'guest'} />}
  </StorefrontLayout>
}
