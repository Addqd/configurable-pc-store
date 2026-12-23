import { relativeSavedDate } from '../i18n/format'
import { buildSlotLabel } from '../i18n/characteristics'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useNavigate } from 'react-router'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import {
  useBuilderStore, countSelected, emptyBuilderSelections, BUILDER_CATEGORIES, CATEGORY_LABELS, type BuilderCategory,
} from '../stores/builderStore'
import type { BuildComponent } from '../stores/cartStore'
import type { SavedBuildOut } from '../api/generated/model'
import {
  useListBuildsApiV1BuildsGet, useCheckCompatibilityApiV1BuildsBuildIdCompatibilityGet,
  deleteBuildApiV1BuildsBuildIdDelete, addBuildApiV1CartBuildsPost,
  getBuildEditorApiV1BuildsBuildIdEditorGet,
} from '../api/generated/client'
import { productFromDetail } from '../api/catalogAdapter'
import { invalidateCart, invalidateSavedBuilds } from '../api/queryInvalidation'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAccountStore, selectActiveAccount, currentSessionIdentity, isCurrentSession } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { notifications } from '../lib/notifications'
import { primaryQueryErrorStatus } from '../api/errorStatus'
import { ErrorPage } from '../components/error/ErrorPage'
import { useFormatPrice } from '../utils/useFormatPrice'
import placeholder from '../assets/placeholder.jpg'
import { BUILD_COVER_FALLBACK, buildCoverUrl } from '../utils/buildCover'
import { FiBox, FiPlus, FiShoppingCart, FiTrash2, FiFolder } from 'react-icons/fi'
import { SavedBuildsSkeleton, SavedBuildCompatibilitySkeleton } from '../components/skeletons/StoreSkeletons'
import { useOverlayMotion } from '../lib/modalMotion'

interface SavedBuildsQueryState {
  data: SavedBuildOut[] | undefined
  isLoading: boolean
  isError: boolean
}

function SnapshotImage({ src, alt, className, fallback = placeholder }: { src?: string; alt: string; className: string; fallback?: string }) {
  return <img src={src || fallback} alt={alt} loading="lazy"
    onError={(event) => { if (event.currentTarget.src !== new URL(fallback, window.location.href).href) event.currentTarget.src = fallback }}
    className={className} />
}

function SavedComponents({ components }: { components: BuildComponent[] }) {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? 'ru'
  // The snapshot identifies a component by its slot id, so the order and the
  // labels are resolved from the shared slot dictionary.
  const referenceOrder = [
    'Р’РёРґРµРѕРєР°СЂС‚Р°', 'РџСЂРѕС†РµСЃСЃРѕСЂ', 'РњР°С‚РµСЂРёРЅСЃРєР°СЏ РїР»Р°С‚Р°', 'РћРїРµСЂР°С‚РёРІРЅР°СЏ РїР°РјСЏС‚СЊ',
    'РќР°РєРѕРїРёС‚РµР»СЊ', 'Р‘Р»РѕРє РїРёС‚Р°РЅРёСЏ', 'РљРѕСЂРїСѓСЃ', 'РћС…Р»Р°Р¶РґРµРЅРёРµ',
  ]
  const rank = (category: string) => {
    const index = referenceOrder.indexOf(buildSlotLabel(category, 'ru'))
    return index === -1 ? referenceOrder.length : index
  }
  const ordered = [...components].sort((a, b) => rank(a.category) - rank(b.category))
  return (
    <div className="grid grid-cols-1 gap-x-6 md:grid-flow-col md:grid-rows-4 md:grid-cols-2">
      {ordered.map((component, index) => (
        <div key={`${component.category}-${component.name}-${index}`}
          className="grid min-w-0 grid-cols-[36px_minmax(0,1fr)] items-center gap-2 border-b border-border py-1.5 sm:grid-cols-[40px_minmax(0,1fr)]">
          <SnapshotImage src={component.image} alt="" className="h-9 w-9 rounded-md bg-surface object-contain sm:h-10 sm:w-10" />
          <div className="grid min-w-0 gap-0.5 sm:grid-cols-[minmax(100px,0.85fr)_minmax(0,1.7fr)] sm:items-center sm:gap-3">
            <span className="text-xs text-text-muted">{buildSlotLabel(component.category, language)}</span>
            <span className="break-words text-xs font-medium text-text-primary sm:text-sm">{component.name}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function SavedBuildCard({ build, onOpen, onAddToCart, onDelete, pending }: {
  build: SavedBuildOut
  onOpen: () => void
  onAddToCart: () => void
  onDelete: () => void
  /** A request for this build is already in flight (#18). */
  pending?: boolean
}) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const [expanded, setExpanded] = useState(true) // Reference shows the component composition.
  const check = useCheckCompatibilityApiV1BuildsBuildIdCompatibilityGet(build.id, { query: { retry: false } })
  const conflict = check.data?.overall_status === 'incompatible'
  const unknown = check.data?.overall_status !== 'compatible' && !conflict
  const components = (build.items ?? []).map(item => ({ category: CATEGORY_LABELS[item.slot as BuilderCategory] ?? item.slot, name: item.product_name, specs: '', quantity: 1 }))
  const total = (build.items ?? []).reduce((sum, item) => sum + Number(item.price), 0)

  return (
    <article className="min-w-0 overflow-hidden rounded-2xl border border-border bg-surface p-3 shadow-[0_5px_24px_var(--color-shadow)] sm:p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
        <div className="h-[104px] w-[136px] shrink-0 overflow-hidden rounded-lg bg-surface-2">
          <SnapshotImage src={buildCoverUrl(build.image_url)} alt={build.name} className="h-full w-full object-contain" fallback={BUILD_COVER_FALLBACK} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-base font-bold text-text-primary sm:text-lg">{build.name}</h2>
          {build.description && <p className="mt-1 line-clamp-2 text-sm text-text-muted">{build.description}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            {check.isLoading
              ? <SavedBuildCompatibilitySkeleton />
              : <span className={`inline-flex items-center gap-1.5 font-medium ${conflict ? 'text-red-500' : unknown ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  <span className={`h-2 w-2 rounded-full ${conflict ? 'bg-red-500' : unknown ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                  {conflict ? t('saved_builds.compatibility_check') : unknown ? t('saved_builds.compatibility_partial') : t('saved_builds.compatibility_ok')}
                </span>}
            <span className="rounded-md border border-border bg-surface-2 px-2 py-1 text-text-muted">{t('saved_builds.saved_at', { date: relativeSavedDate(Date.parse(build.created_at)) })}</span>
          </div>
        </div>
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 lg:justify-end">
          <strong className="mr-1 whitespace-nowrap text-xl font-bold text-text-primary">{formatPrice(total)}</strong>
          <button type="button" onClick={onOpen}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-hover dark:text-[#08090C]">
            <FiFolder className="h-4 w-4" /> {t('saved_builds.open')}
          </button>
          <button type="button" onClick={onAddToCart} disabled={conflict || unknown || pending}
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-sm font-medium text-text-primary transition-colors hover:bg-surface-3 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-surface-2">
            <FiShoppingCart className="h-4 w-4" /> {t('saved_builds.add_cart')}
          </button>
          <button type="button" aria-label={t('saved_builds.delete_named', { name: build.name })} onClick={onDelete}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border text-text-muted transition-colors hover:border-red-500 hover:text-red-500">
            <FiTrash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="mt-3 overflow-hidden rounded-xl border border-border bg-surface-2">
        <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}
          className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-bold text-text-primary hover:bg-surface-3">
          {t('saved_builds.build_composition')} <span aria-hidden="true" className="text-text-muted">{expanded ? 'вЊѓ' : 'вЊ„'}</span>
        </button>
        {expanded && <div className="border-t border-border px-3 pb-2"><SavedComponents components={components} /></div>}
      </div>
    </article>
  )
}

function SavesContent({ savedBuilds }: { savedBuilds: SavedBuildsQueryState }) {
  const { t } = useTranslation()
  const { enter, exit, shift } = useOverlayMotion()
  const account = useAccountStore(selectActiveAccount)
  const client = useQueryClient()
  const addBuild = useMutation({ mutationFn: (id: number) => addBuildApiV1CartBuildsPost({ saved_build_id: id, quantity: 1 }),
    onMutate: () => ({ session: currentSessionIdentity() }),
    onSuccess: async (_data, _variables, context) => {
      if (!context?.session) return
      notifications.success('notifications.builder.added_to_cart', {
        session: context.session,
        action: { labelKey: 'notifications.actions.open_cart', to: '/cart' },
      })
      // Only the cart changed; the saved-build list is untouched (#20). The
      // addition stays pending until the cart query has refreshed.
      await invalidateCart(client)
    },
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.builder.add_to_cart_failed', { session: context.session })
    } })
  const deleteBuild = useMutation({ mutationFn: (id: number) => deleteBuildApiV1BuildsBuildIdDelete(id),
    onMutate: () => ({ session: currentSessionIdentity() }),
    onSuccess: async (_data, _variables, context) => {
      if (!context?.session) return
      notifications.success('notifications.saved_builds.deleted', { session: context.session })
      // The list only reports the deletion once it no longer shows the row.
      await invalidateSavedBuilds(client)
    },
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.saved_builds.delete_failed', { session: context.session })
    } })
  const startNewBuild = useBuilderStore((state) => state.startNewBuild)
  const openAuthModal = useUIStore((state) => state.openAuthModal)
  const navigate = useNavigate()
  const [pendingDelete, setPendingDelete] = useState<SavedBuildOut | null>(null)
  const [confirmNew, setConfirmNew] = useState(false)
  /**
   * Single-flight guard for Add-to-cart (#18).
   *
   * A rendered `disabled` attribute cannot stop a second click dispatched in the same
   * tick, so the ids currently being added live in a ref; the state copy only drives
   * the button's `pending` prop.
   */
  const inFlightAddIdsRef = useRef(new Set<number>())
  const [inFlightAddIds, setInFlightAddIds] = useState<ReadonlySet<number>>(new Set())
  /**
   * Single-flight guard for the destructive DELETE (#19).
   *
   * While it is set, every way of closing the confirmation is inert and a second
   * confirm cannot send a second request.
   *
   * The ref is the synchronous guard (two confirms in one tick must send one
   * request); the state mirror is the render-visible copy that drives `disabled`
   * and the Escape rule. Reading `ref.current` during render is not reactive, so the
   * rendered state has to come from state.
   */
  const deleteInFlightRef = useRef(false)
  const [deleteInFlight, setDeleteInFlight] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  /** A saved build whose opening waits for the unsaved-draft confirmation (#10). */
  const [pendingOpen, setPendingOpen] = useState<SavedBuildOut | null>(null)
  /** Sequence of open requests, so a late answer cannot replace a newer one (#14). */
  const openSequenceRef = useRef(0)

  const deleteBlocked = deleteInFlight || deleteBuild.isPending

  useEffect(() => {
    if (!pendingDelete && !confirmNew && !pendingOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      // A delete in flight owns the dialog until it settles (#19).
      if (event.key !== 'Escape' || deleteBlocked) return
      setPendingDelete(null); setConfirmNew(false); setPendingOpen(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [pendingDelete, confirmNew, pendingOpen, deleteBlocked])

  if (!account) {
    return (
      <div className="px-4 pt-24">
        <div className="mx-auto max-w-[1120px]">
          <BackButton className="mb-5" />
          <div className="mx-auto max-w-md rounded-2xl border border-border bg-surface p-8 text-center">
            <h1 className="mb-2 text-2xl font-bold text-text-primary">{t('saved_builds.title')}</h1>
            <p className="mb-6 text-text-muted">{t('saved_builds.login_desc')}</p>
            <button type="button" onClick={() => openAuthModal('login')}
              className="rounded-lg bg-primary px-6 py-2.5 font-medium text-white hover:bg-primary-hover dark:text-[#08090C]">{t('saved_builds.login_btn')}</button>
          </div>
        </div>
      </div>
    )
  }

  const builds = [...(savedBuilds.data ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at))

  const startFresh = () => {
    startNewBuild()
    setConfirmNew(false)
    navigate('/builder')
  }
  const newBuild = () => {
    // Opening a new build must not silently discard the current unsaved draft.
    if (countSelected(useBuilderStore.getState().selections) > 0) setConfirmNew(true)
    else startFresh()
  }
  const openBuild = async (build: SavedBuildOut) => {
    // Opening a saved build replaces whatever the configurator currently holds, so
    // an unsaved draft needs the same confirmation as вЂњcreate newвЂќ (#10).
    if (countSelected(useBuilderStore.getState().selections) > 0) {
      setPendingOpen(build)
      return
    }
    await restoreBuild(build)
  }
  /**
   * Restores one owned saved build through the owner-scoped editor endpoint (#14).
   *
   * The public slug lookup is deliberately gone: it filters deactivated products,
   * so a single inactive component used to 404 the whole build. One request now
   * returns every component, inactive ones included, without ever making them
   * purchasable. Nothing is marked as verified вЂ” a restored configuration always
   * needs a fresh server check.
   */
  const restoreBuild = async (build: SavedBuildOut) => {
    // Session that starts this opening: both the restored configuration and the
    // failure report belong to it and to nobody else.
    const session = currentSessionIdentity()
    const requestId = ++openSequenceRef.current
    try {
      const editor = await getBuildEditorApiV1BuildsBuildIdEditorGet(build.id)
      // A late answer must not replace a newer selection, nor cross a session (14).
      if (!isCurrentSession(session) || requestId !== openSequenceRef.current) return
      const selections = emptyBuilderSelections()
      for (const item of editor.items ?? []) {
        if (!BUILDER_CATEGORIES.includes(item.slot as BuilderCategory)) throw new Error('Unknown slot')
        selections[item.slot as BuilderCategory] = productFromDetail(item.product)
      }
      useBuilderStore.getState().openSavedBuild(selections, build.id)
      navigate('/builder')
    } catch {
      if (!isCurrentSession(session) || requestId !== openSequenceRef.current) return
      // Restoring the configuration failed before anything was applied; the shared
      // notification reports it to the session that asked for it and the page keeps
      // its list.
      notifications.error('notifications.saved_builds.load_failed', { session })
    }
  }
  const addToCart = async (build: SavedBuildOut) => {
    // #18: one request per saved build at a time. The guard is checked and set
    // synchronously, before the first await, so two clicks in one tick cannot both
    // reach the server.
    if (inFlightAddIdsRef.current.has(build.id)) return
    inFlightAddIdsRef.current.add(build.id)
    setInFlightAddIds(new Set(inFlightAddIdsRef.current))
    const session = currentSessionIdentity()
    try {
      await addBuild.mutateAsync(build.id)
    } catch {
      // Reported by the mutation callbacks.
    } finally {
      // Only the session that started it may clear the flag, and only while the
      // component is still mounted.
      if (isCurrentSession(session)) {
        inFlightAddIdsRef.current.delete(build.id)
        setInFlightAddIds(new Set(inFlightAddIdsRef.current))
      }
    }
  }
  const confirmDelete = async () => {
    const target = pendingDelete
    if (!target || deleteInFlightRef.current) return
    const session = currentSessionIdentity()
    deleteInFlightRef.current = true
    setDeleteInFlight(true)
    setDeleteError(null)
    try {
      await deleteBuild.mutateAsync(target.id)
      // The row disappears only after the confirmed success and the refreshed list.
      if (isCurrentSession(session)) setPendingDelete(null)
    } catch {
      // The dialog stays open with its own error; the target is kept for a retry.
      if (isCurrentSession(session)) setDeleteError(t('notifications.saved_builds.delete_failed'))
    } finally {
      deleteInFlightRef.current = false
      setDeleteInFlight(false)
    }
  }

  return (
    <div className="px-4 pb-12 pt-24">
      <div className="mx-auto max-w-[1120px]">
        <BackButton className="mb-5" />
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-3xl font-bold text-text-primary">{t('saved_builds.title')}</h1>
          <button type="button" onClick={newBuild} className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-medium text-white hover:bg-primary-hover dark:text-[#08090C]">
            <FiPlus /> {t('saved_builds.create')}
          </button>
        </div>
        {savedBuilds.isError && !savedBuilds.data ? <p role="alert">{t('common.load_error')}</p> : savedBuilds.isLoading ? <SavedBuildsSkeleton /> : builds.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface p-12 text-center">
            <FiBox className="mx-auto mb-4 h-14 w-14 text-text-muted" />
            <h2 className="mb-2 text-xl font-bold text-text-primary">{t('saved_builds.empty_title')}</h2>
            <p className="mb-6 text-text-muted">{t('saved_builds.empty_desc')}</p>
            <button type="button" onClick={newBuild} className="rounded-lg bg-primary px-6 py-2.5 text-white hover:bg-primary-hover dark:text-[#08090C]">{t('saved_builds.empty_btn')}</button>
          </div>
        ) : (
          <div className="space-y-4">
            {builds.map((build) => (
              <SavedBuildCard key={build.id} build={build} onOpen={() => void openBuild(build)} onAddToCart={() => void addToCart(build)} onDelete={() => { setDeleteError(null); setPendingDelete(build) }} pending={inFlightAddIds.has(build.id)} />
            ))}
          </div>
        )}
      </div>
      {/* The presence host keeps each closing confirmation mounted until its exit
          animation ends. */}
      <AnimatePresence>
        {confirmNew ? (
          <div key="saves-create-new" className="fixed inset-0 z-[130] flex items-center justify-center p-4"
            onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmNew(false) }}>
            <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/60"
              initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: exit }} />
            <motion.div role="alertdialog" aria-modal="true" aria-labelledby="new-saved-build-title"
              className="relative w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl"
              initial={{ opacity: 0, y: shift }} animate={{ opacity: 1, y: 0, transition: enter }} exit={{ opacity: 0, y: shift, transition: exit }}>
              <h2 id="new-saved-build-title" className="mb-3 text-lg font-bold text-text-primary">{t('saved_builds.create_new_title')}</h2>
              <p className="mb-5 text-sm text-text-muted">{t('saved_builds.create_new_desc')}</p>
              <div className="flex flex-wrap justify-end gap-3">
                <button type="button" autoFocus onClick={() => setConfirmNew(false)} className="rounded-lg border border-border px-4 py-2 text-text-primary hover:bg-surface-3">{t('builder.cancel')}</button>
                <button type="button" onClick={startFresh} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('saved_builds.create_new_btn')}</button>
              </div>
            </motion.div>
          </div>
        ) : null}
        {pendingOpen ? (
          <div key="saves-open-build" className="fixed inset-0 z-[130] flex items-center justify-center p-4"
            onMouseDown={(event) => { if (event.target === event.currentTarget) setPendingOpen(null) }}>
            <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/60"
              initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: exit }} />
            <motion.div role="alertdialog" aria-modal="true" aria-labelledby="open-saved-build-title"
              className="relative w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl"
              initial={{ opacity: 0, y: shift }} animate={{ opacity: 1, y: 0, transition: enter }} exit={{ opacity: 0, y: shift, transition: exit }}>
              <h2 id="open-saved-build-title" className="mb-3 text-lg font-bold text-text-primary">{t('saved_builds.open_confirm_title')}</h2>
              <p className="mb-5 text-sm text-text-muted">{t('saved_builds.open_confirm_desc')}</p>
              <div className="flex flex-wrap justify-end gap-3">
                <button type="button" autoFocus onClick={() => setPendingOpen(null)} className="rounded-lg border border-border px-4 py-2 text-text-primary hover:bg-surface-3">{t('builder.cancel')}</button>
                <button type="button" onClick={() => { const target = pendingOpen; setPendingOpen(null); if (target) void restoreBuild(target) }} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white hover:bg-primary-hover dark:text-[#08090C]">{t('saved_builds.open_confirm_btn')}</button>
              </div>
            </motion.div>
          </div>
        ) : null}
        {pendingDelete ? (
          <div key="saves-delete-build" className="fixed inset-0 z-[130] flex items-center justify-center p-4"
            onMouseDown={(event) => { if (event.target === event.currentTarget && !deleteBlocked) setPendingDelete(null) }}>
            <motion.div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-black/60"
              initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: exit }} />
            <motion.div role="alertdialog" aria-modal="true" aria-labelledby="delete-saved-build-title"
              className="relative w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl"
              initial={{ opacity: 0, y: shift }} animate={{ opacity: 1, y: 0, transition: enter }} exit={{ opacity: 0, y: shift, transition: exit }}>
              <h2 id="delete-saved-build-title" className="mb-3 text-lg font-bold text-text-primary">{t('saved_builds.delete_title')}</h2>
              <p className="mb-5 break-words text-sm text-text-muted">{t('saved_builds.delete_desc', { name: pendingDelete.name })}</p>
              {deleteError && <p role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-500">{deleteError}</p>}
              <div className="flex flex-wrap justify-end gap-3">
                <button type="button" autoFocus onClick={() => { if (!deleteBlocked) { setPendingDelete(null); setDeleteError(null) } }} disabled={deleteBlocked} className="rounded-lg border border-border px-4 py-2 text-text-primary hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-60">{t('builder.cancel')}</button>
                <button type="button" onClick={() => void confirmDelete()} disabled={deleteBlocked} className="rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60">{t('saved_builds.delete_btn')}</button>
              </div>
            </motion.div>
          </div>
      ) : null}
      </AnimatePresence>
    </div>
  )
}

export function SavesPage() {
  const accountId = useAccountStore((state) => state.activeAccountId)
  const account = useAccountStore(selectActiveAccount)
  const savedBuilds = useListBuildsApiV1BuildsGet({ query: { enabled: !!account, retry: false } })
  // The saved-builds list is the whole page, so a failure without data replaces the
  // outer chrome. Per-build compatibility checks and mutations stay local.
  const errorStatus = account ? primaryQueryErrorStatus(savedBuilds) : null
  if (errorStatus) return <ErrorPage status={errorStatus} />
  return <StorefrontLayout><SavesContent key={accountId ?? 'guest'} savedBuilds={savedBuilds} /></StorefrontLayout>
}
