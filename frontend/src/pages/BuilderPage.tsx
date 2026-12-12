import { useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { useAccountStore, currentSessionIdentity, isCurrentSession } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import { BuilderComponentRow } from '../components/BuilderComponentRow'
import { BuilderSidebar } from '../components/BuilderSidebar'
import { BuilderSpecsTable } from '../components/BuilderSpecsTable'
import { BuilderActions } from '../components/BuilderActions'
import { BuilderConflictsModal } from '../components/BuilderConflictsModal'
import {
  useBuilderStore, BUILDER_CATEGORIES, countSelected, selectionSignature,
  type BuilderSelections,
} from '../stores/builderStore'
import { createBuildApiV1BuildsPost, updateBuildApiV1BuildsBuildIdPut, addBuildApiV1CartBuildsPost, useGetBuildApiV1BuildsBuildIdGet, checkCurrentCompatibilityApiV1BuildsCompatibilityPost } from '../api/generated/client'
import { notifications } from '../lib/notifications'
import { invalidateCart, invalidateSavedBuilds } from '../api/queryInvalidation'
import type { SavedBuildOut } from '../api/generated/model'
import {
  buildCartRequest, resolveSavedBuildIdentity, type BuildCartRequest, type BuildSelectionItem,
} from './builderCartRequest'
import { FiCheckCircle, FiAlertTriangle } from 'react-icons/fi'
import { checkTouchesComponent, compatibilityMessage } from '../data/compatibilityMessages'
import { ApiError } from '../api/transport'
import { isDraftDirty, normalizeText } from '../utils/draftComparison'
import { DiscardChangesDialog } from '../components/DiscardChangesDialog'
import { BuilderCompatibilitySkeleton } from '../components/skeletons/BuilderSkeletons'
import { useOverlayMotion } from '../lib/modalMotion'

/** Component items of one configuration, the exact payload the server checks. */
function selectionItems(selections: BuilderSelections): BuildSelectionItem[] {
  return BUILDER_CATEGORIES.flatMap(slot => selections[slot] ? [{ slot, product_id: selections[slot]!.id }] : [])
}

export function BuilderPage() {
  const { t } = useTranslation()
  const { enter, exit, shift } = useOverlayMotion()
  const [confirmAction, setConfirmAction] = useState<'clear' | null>(null)
  const [conflictModalFor, setConflictModalFor] = useState<string | null>(null)
  const [cartError, setCartError] = useState('')
  // A cart submission is guarded synchronously: a second click can arrive before
  // React commits the pending state, so the rendered disabled attribute alone
  // cannot prevent a duplicate request.
  const cartSubmissionRef = useRef(false)
  const [cartSubmitting, setCartSubmitting] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState(t('builder.save_name_placeholder'))
  const [saveDescription, setSaveDescription] = useState('')
  /**
   * Baseline of the save dialog's own two text fields (#10).
   *
   * Deliberately not the PC configuration: editing components is the point of the
   * page, not a draft of this dialog.
   */
  const [saveBaseline, setSaveBaseline] = useState({ name: '', description: '' })
  const [confirmDiscardSave, setConfirmDiscardSave] = useState(false)
  const [saveError, setSaveError] = useState('')
  // The row returned by the last successful save. The saved-build query may still
  // answer the previous version, and the saved identity must not be lost meanwhile.
  const [savedRow, setSavedRow] = useState<{ accountId: string; build: SavedBuildOut } | null>(null)
  const openAuthModal = useUIStore((state) => state.openAuthModal)
  const activeAccountId = useAccountStore((state) => state.activeAccountId)
  const editingBuildId = useBuilderStore((state) => state.editingBuildId)
  const selections = useBuilderStore((state) => state.selections)
  const verification = useBuilderStore((state) => state.verification)
  const startVerification = useBuilderStore((state) => state.startVerification)
  const settleVerification = useBuilderStore((state) => state.settleVerification)
  const clearAll = useBuilderStore((state) => state.clearAll)
  const count = countSelected(selections)
  const total = BUILDER_CATEGORIES.length
  const complete = count === total
  const signature = selectionSignature(selections)
  // A verdict belongs to one exact configuration; anything else is not a result.
  const current = verification && verification.signature === signature ? verification : null
  const phase = current?.phase ?? 'idle'
  const checks = current?.checks ?? []
  const checking = phase === 'checking'
  const compatible = phase === 'compatible'
  const incompatible = phase === 'incompatible'
  const conflicts = incompatible ? checks.filter(item => item.status === 'incompatible') : []
  const unresolved = phase === 'unknown' ? checks.filter(item => item.status === 'unknown') : []
  const showConflicts = conflictModalFor === signature && incompatible && conflicts.length > 0
  const client = useQueryClient()
  const saved = useGetBuildApiV1BuildsBuildIdGet(editingBuildId ?? 0, { query: { enabled: !!activeAccountId && editingBuildId !== null, retry: false } })
  // Only the name/description of the edited build still come from the server; the
  // cart no longer depends on saving the configuration first.
  const items = selectionItems(selections)
  const savedPending = editingBuildId !== null && !!activeAccountId && saved.isPending
  const savedStatus = saved.error instanceof ApiError ? saved.error.status : 0
  const savedMissing = saved.isError && savedStatus === 404
  const savedForbidden = saved.isError && (savedStatus === 401 || savedStatus === 403)
  const messages = (incompatible ? conflicts : unresolved).map(item => compatibilityMessage(item, t))
  const canCreate = complete && !checking
  // Only this account's just-saved row may identify the opened build.
  const savedIdentity = resolveSavedBuildIdentity({
    editingBuildId,
    queried: saved.data,
    saved: savedRow && savedRow.accountId === activeAccountId ? savedRow.build : null,
    missing: savedMissing,
  })
  const missing = BUILDER_CATEGORIES.filter((category) => !selections[category])
  const validationMessage = [
    missing.length > 0 ? t('builder.select_missing', { components: missing.map((category) => t('builder.components.' + category)).join(', ') }) : '',
  ].filter(Boolean).join(' ')
  const addBuild = useMutation({ mutationFn: (body: BuildCartRequest) => addBuildApiV1CartBuildsPost(body),
    onMutate: () => ({ session: currentSessionIdentity() }),
    onSuccess: async (_data, _variables, context) => {
      if (!context?.session) return
      notifications.success('notifications.builder.added_to_cart', {
        session: context.session,
        action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
      })
      // The original completion contract: the submission stays pending until the
      // affected queries have been refreshed. Only the cart changed — the public
      // catalog, the orders and the saved builds are untouched (#20).
      await invalidateCart(client)
    },
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.builder.add_to_cart_failed', { session: context.session })
    } })
  const saveMutation = useMutation({ mutationFn: async ({ name, description }: { name: string; description: string }) => {
    if (editingBuildId === null) return createBuildApiV1BuildsPost({ name, description, items })
    return updateBuildApiV1BuildsBuildIdPut(editingBuildId, { name, description, items })
  }, onMutate: () => ({
    session: currentSessionIdentity(),
    editing: editingBuildId !== null,
  }), onSettled: undefined, onSuccess: async (_data, _variables, context) => {
    if (!context?.session) return
    // Only the saved-build data of this account is stale — and only after a
    // confirmed save. A failed save must not trigger any refetch (#20).
    await invalidateSavedBuilds(client)
    notifications.success(context.editing ? 'notifications.builder.updated' : 'notifications.builder.saved', {
      session: context.session,
      // The approved way to reach the builds this save just created or updated.
      action: { labelKey: 'notifications.actions.open_saved_builds', to: '/builds' },
    })
  } })

  const handleAddToCart = async () => {
    // The server re-validates compatibility, stock and prices; this is only the
    // client-side gate that requires an explicit check of these exact selections.
    if (cartSubmissionRef.current || cartSubmitting || addBuild.isPending) return
    if (!complete || !compatible || checking) return
    if (!activeAccountId) { openAuthModal('login'); return }
    // The submitted configuration is captured now: later edits must not be
    // reported as bought, and a session change must not receive this answer.
    const submittedItems = selectionItems(selections)
    // The submission describes the configuration verified above: the opened saved
    // build only when its own selections are exactly these, otherwise the build is
    // sent as the direct configuration the user actually verified.
    const body = buildCartRequest(submittedItems, savedIdentity)
    if (!body) {
      setCartError(t('builder.saved_build_unavailable'))
      return
    }
    cartSubmissionRef.current = true
    setCartSubmitting(true)
    setCartError('')
    try {
      // The confirmation is emitted by the shared mutation callbacks: one toast
      // per completed submission, bound to the account that started it.
      await addBuild.mutateAsync(body)
    } catch {
      // Reported by the mutation's error callback; nothing to keep inline.
    } finally {
      cartSubmissionRef.current = false
      setCartSubmitting(false)
    }
  }

  const requestClear = () => {
    if (count > 0) setConfirmAction('clear')
  }

  const handleCreate = async () => {
    // A second submission while a check is in flight is never started.
    if (!canCreate || useBuilderStore.getState().verification?.phase === 'checking') return
    // The submitted configuration is captured now: any later change makes this
    // response outdated instead of silently verifying another build.
    const requested = signature
    const requestedItems = selectionItems(selections)
    setConflictModalFor(null)
    setCartError('')
    const requestId = startVerification(requested)
    try {
      const result = await checkCurrentCompatibilityApiV1BuildsCompatibilityPost({ items: requestedItems })
      // Only this attempt may settle, and only while it is still the pending one.
      const accepted = settleVerification(requestId, requested, result.overall_status, result.items ?? [])
      if (accepted && result.overall_status === 'incompatible') setConflictModalFor(requested)
    } catch {
      settleVerification(requestId, requested, 'failed', [])
    }
  }

  const requestSave = () => {
    if (count === 0) return
    if (!activeAccountId) {
      openAuthModal('login')
      return
    }
    // The newest known version of the opened build, so a rename made moments ago
    // is not replaced by the previous name while the query refetches.
    const editing = savedIdentity.state === 'build' ? savedIdentity.build : null
    const nextName = editing?.name ?? t('builder.save_name_placeholder')
    const nextDescription = editing?.description ?? ''
    setSaveName(nextName)
    setSaveDescription(nextDescription)
    // The baseline is captured when the dialog opens, so editing a field and
    // returning it to its original value reports «clean» again.
    setSaveBaseline({ name: nextName, description: nextDescription })
    setConfirmDiscardSave(false)
    setSaveError('')
    setSaveOpen(true)
  }

  /** Whether the dialog's own text draft differs from the values it opened with. */
  const saveDialogDirty = saveOpen && isDraftDirty(
    { name: normalizeText(saveBaseline.name), description: normalizeText(saveBaseline.description) },
    { name: normalizeText(saveName), description: normalizeText(saveDescription) },
  )

  /**
   * The single dismissal path of the save dialog (#10).
   *
   * Inert while the save is pending, asks for confirmation only when the two text
   * fields really changed, and closes directly otherwise.
   */
  const requestCloseSaveDialog = () => {
    if (saveMutation.isPending) return
    if (confirmDiscardSave) return
    if (saveDialogDirty) {
      setConfirmDiscardSave(true)
      return
    }
    setSaveOpen(false)
  }

  const submitSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaveError('')
    // Session that starts this save: the confirmation belongs to it and to nobody
    // else, even if the dialog is answered after a session change.
    const session = currentSessionIdentity()
    if (!activeAccountId) { setSaveOpen(false); openAuthModal('login'); return }
    if (!saveName.trim()) { setSaveError(t('builder.save_error_required')); return }
    if (saveName.trim().length > 100) { setSaveError(t('builder.save_error_maxlen')); return }
    try {
      const build = await saveMutation.mutateAsync({ name: saveName.trim(), description: saveDescription.trim() })
      // Only the session that started this save may take over its result: a late
      // answer must not change another session's editing identity or dialog.
      if (!isCurrentSession(session)) return
      useBuilderStore.setState({ editingBuildId: build.id })
      // The returned row carries the name and selections this flow must use now.
      setSavedRow({ accountId: activeAccountId, build })
      setSaveOpen(false)
    } catch (error) {
      // A failure of a session that is already gone has nothing to explain here.
      if (!isCurrentSession(session)) return

      // The dialog stays open, so every unsuccessful save keeps its explanation
      // next to the fields: the save limit keeps its own message and every other
      // failure uses the generic localized one. The notification reports the
      // failed server operation too, but is never the only feedback here.
      setSaveError(error instanceof ApiError && error.status === 409
        ? t('builder.limit_reached')
        : t('builder.save_error_account'))
      notifications.error(editingBuildId !== null ? 'notifications.builder.update_failed' : 'notifications.builder.save_failed', { session })
    }
  }

  const confirmClear = () => {
    // Resets selections, verification and every piece of feedback for them.
    clearAll()
    setConflictModalFor(null)
    setCartError('')
    setConfirmAction(null)
    notifications.success('notifications.builder.cleared', { session: currentSessionIdentity() })
  }

  // Page chrome: the conflict list and the two dialogs stay outside the single main.
  // The presence host keeps the closing dialog mounted until its exit animation ends.
  const overlays = (
    <AnimatePresence>
      {showConflicts && <BuilderConflictsModal key="builder-conflicts" conflicts={conflicts} onClose={() => setConflictModalFor(null)} />}
      {confirmAction ? (
        <div key="builder-clear-confirm" className="fixed inset-0 z-[130] flex items-center justify-center p-4"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmAction(null) }}>
          <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/60"
            initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: exit }} />
          <motion.div role="alertdialog" aria-modal="true" aria-labelledby="builder-confirm-title"
            className="relative w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-xl"
            initial={{ opacity: 0, y: shift }} animate={{ opacity: 1, y: 0, transition: enter }} exit={{ opacity: 0, y: shift, transition: exit }}>
            <h2 id="builder-confirm-title" className="mb-2 text-lg font-bold text-text-primary">
              {t('builder.clear_title')}
            </h2>
            <p className="mb-6 text-sm text-text-muted">{t('builder.clear_desc')}</p>
            <div className="flex gap-3">
              <button type="button" autoFocus onClick={() => setConfirmAction(null)}
                className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-sm text-text-primary hover:bg-surface-3">{t('builder.cancel')}</button>
              <button type="button" onClick={confirmClear}
                className="flex-1 rounded-lg bg-red-600 px-3 py-2.5 text-sm font-semibold text-white hover:bg-red-700">
                {t('builder.clear')}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
      {saveOpen ? (
        <div key="builder-save-build" className="fixed inset-0 z-[130] flex items-center justify-center p-4"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !confirmDiscardSave) requestCloseSaveDialog() }}
          // Escape is one of the four dismissal paths and must be guarded too.
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            if (confirmDiscardSave) setConfirmDiscardSave(false)
            else requestCloseSaveDialog()
          }}>
          <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/60"
            initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: exit }} />
          <motion.div role="dialog" aria-modal="true" aria-labelledby="builder-save-title"
            className="relative w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl"
            initial={{ opacity: 0, y: shift }} animate={{ opacity: 1, y: 0, transition: enter }} exit={{ opacity: 0, y: shift, transition: exit }}>
            <h2 id="builder-save-title" className="mb-4 text-lg font-bold text-text-primary">
              {editingBuildId !== null ? t('builder.save_changes') : t('builder.save_build')}
            </h2>
            <form onSubmit={submitSave} className="space-y-4" noValidate>
              <div>
                <label htmlFor="build-save-name" className="mb-1.5 block text-sm font-medium text-text-primary">{t('builder.save_name_label')}</label>
                <input id="build-save-name" autoFocus value={saveName} onChange={(event) => { setSaveName(event.target.value); setSaveError('') }}
                  maxLength={101} placeholder={t('builder.save_name_placeholder')} aria-invalid={Boolean(saveError)} aria-describedby={saveError ? "build-save-error" : undefined}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-text-primary focus:outline-none focus:ring-2 focus:ring-primary" />
                {saveError && <p id="build-save-error" role="alert" className="mt-1 text-xs text-red-500">{saveError}</p>}
              </div>
              <div>
                <label htmlFor="build-save-description" className="mb-1.5 block text-sm font-medium text-text-primary">{t('builder.save_desc_label')}</label>
                <textarea id="build-save-description" value={saveDescription} maxLength={300}
                  onChange={(event) => setSaveDescription(event.target.value)} rows={3}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-text-primary focus:outline-none focus:ring-2 focus:ring-primary" />
              </div>
              <div className="flex flex-wrap justify-end gap-3">
                <button type="button" onClick={requestCloseSaveDialog} className="rounded-lg border border-border px-4 py-2 text-text-primary hover:bg-surface-3">{t('builder.cancel')}</button>
                <button type="submit" disabled={saveMutation.isPending} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('builder.save')}</button>
              </div>
            </form>
          </motion.div>

          {/* #10: nested above the dialog, reusing the project's confirmation pattern. */}
          <DiscardChangesDialog
            open={confirmDiscardSave}
            title={t('common.unsaved_title')}
            description={t('common.unsaved_desc')}
            pending={saveMutation.isPending}
            onStay={() => setConfirmDiscardSave(false)}
            onDiscard={() => { setConfirmDiscardSave(false); setSaveOpen(false) }}
          />
        </div>
      ) : null}
    </AnimatePresence>
  )

  return (
    <StorefrontLayout mainClassName="px-4 pb-12 pt-20" overlays={overlays}>
        <div className="mx-auto max-w-[1320px]">
          <BackButton className="mb-4" />
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(310px,366px)]">
            <section className="min-w-0 rounded-2xl border border-border bg-surface p-4 shadow-[0_5px_24px_var(--color-shadow)] sm:p-5">
              <div className="mb-4">
                <h1 className="text-2xl font-bold tracking-tight text-text-primary sm:text-3xl">{t('builder.title')}</h1>
                <p className="mt-1 text-sm leading-relaxed text-text-muted">
                  {t('builder.subtitle')}
                </p>
              </div>

              <div className="space-y-2">
                {BUILDER_CATEGORIES.map((category) => <BuilderComponentRow key={category} category={category} conflicts={[...new Set(conflicts.filter(item => checkTouchesComponent(item.slot, category)).map(item => compatibilityMessage(item, t)))]} />)}
              </div>

              <div className="mt-3"><BuilderSpecsTable /></div>
              <div className="mt-3">
                <BuilderActions
                  onCreate={() => { void handleCreate() }}
                  onClear={requestClear}
                  onSave={requestSave}
                  hasSelections={count > 0 || editingBuildId !== null}
                  canCreate={canCreate}
                  canSave={count > 0 && !savedPending}
                  validationMessage={validationMessage}
                />
              </div>
              {savedPending && (
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-border bg-surface-2 p-3">
                  <BuilderCompatibilitySkeleton testId="builder-saved-build-skeleton" />
                </div>
              )}
              {editingBuildId !== null && saved.isError && (
                <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 p-3 text-sm text-text-primary">
                  <span>{savedMissing
                    ? t('builder.saved_build_missing')
                    : savedForbidden ? t('builder.saved_build_forbidden') : t('common.load_error')}</span>
                  {!savedMissing && !savedForbidden && (
                    <button type="button" onClick={() => void saved.refetch()}
                      className="rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium text-text-primary hover:border-border-hover">{t('common.retry')}</button>
                  )}
                </div>
              )}
              {incompatible && (
                <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-text-primary">
                  <FiAlertTriangle className="shrink-0 text-red-500" />
                  <span className="text-red-500">{t('builder.conflict_notice', { count: conflicts.length })}</span>
                  <button type="button" onClick={() => setConflictModalFor(signature)}
                    className="rounded-md border border-red-500/40 bg-surface px-3 py-1 text-sm font-medium text-text-primary hover:border-red-500">
                    {t('builder.conflict_notice_details')}
                  </button>
                </div>
              )}
              {phase === 'unknown' && (
                <div role="alert" className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-600 dark:text-amber-400">
                  {t('builder.unknown_notice', { count: unresolved.length })}
                </div>
              )}
              {phase === 'failed' && (
                <div role="alert" className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500">
                  {t('builder.check_failed')}
                </div>
              )}
              {compatible && (
                <div role="status" className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-text-primary">
                  <FiCheckCircle className="text-emerald-500" />{t('builder.build_ready')}
                </div>
              )}
              {cartError && (
                <div role="alert" className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500">
                  {cartError}
                </div>
              )}
            </section>
            <BuilderSidebar onAddToCart={() => { void handleAddToCart() }} status={compatible ? 'compatible' : incompatible ? 'incompatible' : 'unknown'}
              canAdd={compatible} checked={phase === 'compatible' || phase === 'incompatible' || phase === 'unknown'}
              loading={checking} error={phase === 'failed'} messages={messages}
              submitting={cartSubmitting || addBuild.isPending} />
          </div>
        </div>
    </StorefrontLayout>
  )
}
