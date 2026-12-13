import { useCallback, useEffect, useRef } from 'react'
import { useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AdminDialog } from '../components/admin/AdminDialog'
import { adminPrimaryButton, adminSecondaryButton } from '../components/admin/adminStyles'
import { useDialogTitleId } from '../components/admin/useDialogTitleId'

/**
 * Guards a page whose form holds unsaved work (#3).
 *
 * Two independent mechanisms, because they cover different departures:
 *
 * - **Internal navigation** (links, Back/Forward, a tab change that would unmount
 *   the draft) goes through React Router's data-router `useBlocker`, so the user
 *   gets the application's own dialog instead of a native `confirm()`.
 * - **Reload, tab close, typed URL** cannot be intercepted by the router;
 *   `beforeunload` is the only hook the browser offers there. The browser owns that
 *   wording and may require a prior user interaction, so no custom text is promised.
 *
 * The dialog reuses `AdminDialog`, which is the existing modal shell of the admin
 * area: same overlay, focus trap, Escape handling and focus restoration.
 *
 * @param shouldBlock whether leaving right now would discard data.
 * @returns the dialog to render, and the underlying blocker for tests.
 */
export function useUnsavedChangesGuard(shouldBlock: boolean) {
  const { t } = useTranslation()
  const titleId = useDialogTitleId('unsaved-changes-dialog')
  /**
   * Synchronous action guard.
   *
   * `proceed()`/`reset()` are synchronous, but two clicks can still be dispatched
   * before React re-renders the closing dialog; only a ref can stop the second one
   * from settling a navigation that is already gone.
   */
  const settlingRef = useRef(false)
  /**
   * Synchronous escape hatch for a navigation the page itself starts.
   *
   * A successful save navigates in the very same tick, when the committed
   * `shouldBlock` is still the pre-save value. Setting this flag from the event
   * handler (never during render) makes that one departure legal without weakening
   * the guard for any later one.
   */
  const allowedRef = useRef(false)
  const allowDeparture = useCallback(() => { allowedRef.current = true }, [])

  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: {
        currentLocation: { pathname: string; search: string }
        nextLocation: { pathname: string; search: string }
      }) =>
        shouldBlock
        && !allowedRef.current
        && `${currentLocation.pathname}${currentLocation.search}`
        !== `${nextLocation.pathname}${nextLocation.search}`,
      [shouldBlock],
    ),
  )

  useEffect(() => {
    if (!shouldBlock) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (allowedRef.current) return
      // `preventDefault()` plus a non-empty `returnValue` is the legacy-compatible
      // way to ask the browser for its own confirmation prompt.
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [shouldBlock])

  const settle = (proceed: boolean) => {
    if (settlingRef.current) return
    settlingRef.current = true
    try {
      // The blocked navigation must be resumed or cancelled explicitly; leaving it
      // pending would freeze every later navigation of the router.
      if (proceed) blocker.proceed?.()
      else blocker.reset?.()
    } finally {
      settlingRef.current = false
    }
  }

  // The dialog is always handed back and owns its presence: `open` drives the exit
  // animation, so leaving the blocked state fades the confirmation out instead of
  // removing it in the same commit.
  const dialog = (
    <AdminDialog open={blocker.state === 'blocked'} onClose={() => settle(false)} labelledBy={titleId} widthClass="max-w-[460px]">
      <h2 id={titleId} className="text-lg font-semibold text-text-primary">
        {t('admin.form.unsaved_title')}
      </h2>
      <p className="mt-2 text-sm text-secondary">{t('admin.form.unsaved_desc')}</p>
      <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <button type="button" onClick={() => settle(false)} className={adminSecondaryButton}>
          {t('admin.form.unsaved_stay')}
        </button>
        <button type="button" onClick={() => settle(true)} className={adminPrimaryButton}>
          {t('admin.form.unsaved_leave')}
        </button>
      </div>
    </AdminDialog>
  )

  return { dialog, blocker, allowDeparture }
}
