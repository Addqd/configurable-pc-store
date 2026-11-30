import { useAccountStore } from '../stores/accountStore'

/**
 * Central notification API, lifecycle and account isolation.
 *
 * One module owns every notification of the application: the visible list, the
 * FIFO queue, the ONE authoritative timer per notification, the pause/resume
 * state and the account scope. Feature components and hooks only call
 * `notifications.success/error/info/warning`; they never talk to the toast
 * renderer, never start their own timer and never stack a second countdown on
 * top of it.
 *
 * Time model
 * ----------
 * `remainingMs` counts *active* display time. It only decreases while a
 * notification is actually shown, no pause source is active and no global hold
 * (open modal dialog, hidden document) is set. Every visible notification
 * accounts its elapsed time against a monotonic clock (`performance.now()`),
 * so a re-render, a theme change, a route navigation or a repeated
 * pause/resume cycle can never restart or extend its countdown. The progress
 * value rendered by the toast and the dismissal are derived from the same
 * number, so the visual indicator and the actual close always agree.
 */

export const NOTIFICATION_DURATION_MS = 5000
/** Approved limit: three fully readable cards; everything else waits in line. */
export const MAX_VISIBLE_NOTIFICATIONS = 3

export type NotificationVariant = 'success' | 'error' | 'info' | 'warning'

export interface NotificationAction {
  /** Localized label key of the optional navigation action. */
  labelKey: string
  /** In-app route the action opens (never an external, untrusted URL). */
  to: string
}

export interface NotificationOptions {
  /** i18next interpolation values for the localized message. */
  values?: Record<string, unknown>
  /** Optional navigation action, e.g. opening the cart or the saved builds. */
  action?: NotificationAction
  /**
   * Account the result belongs to, captured when the operation started.
   * `undefined` binds the notification to the session that is active at call
   * time; `null` marks a public notification.
   */
  accountId?: string | null
}

export interface NotificationView {
  id: string
  variant: NotificationVariant
  messageKey: string
  values?: Record<string, unknown>
  action?: NotificationAction
  /** Remaining active display time in milliseconds. */
  remainingMs: number
  /** Total active display time in milliseconds. */
  totalMs: number
  /** `remainingMs / totalMs`, in the 0..1 range. */
  progress: number
  paused: boolean
}

interface NotificationRecord extends NotificationView {
  accountId: string | null
  /** Moment (monotonic ms) the remaining time was last accounted for. */
  accountedAt: number | null
  /** Pause sources of this notification: `hover`, `focus`. */
  pauses: Set<string>
}

let sequence = 0
let visible: NotificationRecord[] = []
let queue: NotificationRecord[] = []
let frame: number | null = null
/** Global holds that pause every countdown: an open modal, a hidden document. */
const holds = new Set<string>()
let snapshot: readonly NotificationView[] = []
const listeners = new Set<() => void>()
const dismissListeners = new Set<(id: string) => void>()
let accountId: string | null = null

const monotonicNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()

const currentAccountId = (): string | null => useAccountStore.getState().activeAccountId ?? null

const viewOf = (record: NotificationRecord): NotificationView => ({
  id: record.id,
  variant: record.variant,
  messageKey: record.messageKey,
  values: record.values,
  action: record.action,
  remainingMs: record.remainingMs,
  totalMs: record.totalMs,
  progress: record.totalMs > 0 ? record.remainingMs / record.totalMs : 0,
  paused: isPaused(record),
})

/** A dialog is open: the notification would be covered by its scrim. */
function modalVisible(): boolean {
  return typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]') !== null
}

/**
 * Keeps the modal hold in sync with the DOM.
 *
 * A document-wide MutationObserver would notice a dialog immediately, but it
 * costs a mutation record on every node the application renders. The check runs
 * inside the frame loop instead: it only happens while a notification is actually
 * counting down, and a dialog that opens during that countdown pauses it in the
 * next frame.
 */
function syncModalHold(): void {
  if (modalVisible()) holds.add('modal')
  else holds.delete('modal')
}

function isPaused(record: NotificationRecord): boolean {
  return record.pauses.size > 0 || holds.size > 0
}

function publish(): void {
  snapshot = visible.map(viewOf)
  listeners.forEach((listener) => listener())
}

function startFrameLoop(): void {
  if (frame !== null || typeof requestAnimationFrame !== 'function') return
  frame = requestAnimationFrame(tick)
}

function stopFrameLoop(): void {
  if (frame === null) return
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
  frame = null
}

/**
 * Accounts the elapsed time of one notification up to `now` and (re)starts or
 * stops its running segment. `remainingMs` never increases, so no cycle of
 * pauses can hand time back to a notification.
 */
function account(record: NotificationRecord, now: number, running: boolean): void {
  // `accountedAt !== null` means the previous segment was running, so the time
  // up to `now` is elapsed active display time and is subtracted exactly once.
  if (record.accountedAt !== null) {
    record.remainingMs = Math.max(0, record.remainingMs - (now - record.accountedAt))
  }
  record.accountedAt = running ? now : null
}

function tick(): void {
  frame = null
  syncModalHold()
  const now = monotonicNow()
  const expired: NotificationRecord[] = []
  let changed = false
  for (const record of visible) {
    const before = record.remainingMs
    account(record, now, !isPaused(record))
    if (record.remainingMs !== before) changed = true
    if (record.remainingMs === 0) expired.push(record)
  }
  if (expired.length > 0) {
    // Dismissed through the same single path a manual close uses.
    expired.forEach((record) => removeFromVisible(record.id))
    fillSlots()
    changed = true
  }
  if (changed) publish()
  // The loop stays alive while a notification is visible: it is what notices a
  // modal that closed (no DOM event reports that) and resumes the countdown.
  if (visible.length > 0) startFrameLoop()
  else stopFrameLoop()
}

function removeFromVisible(id: string): boolean {
  const index = visible.findIndex((record) => record.id === id)
  if (index === -1) return false
  visible = [...visible.slice(0, index), ...visible.slice(index + 1)]
  dismissListeners.forEach((listener) => listener(id))
  return true
}

/** Moves queued notifications into the free slots; their countdown starts now. */
function fillSlots(): void {
  syncModalHold()
  const now = monotonicNow()
  const entering: NotificationRecord[] = []
  while (visible.length + entering.length < MAX_VISIBLE_NOTIFICATIONS && queue.length > 0) {
    const next = queue[0]!
    queue = queue.slice(1)
    // A queued notification must never expire before it is actually shown.
    next.remainingMs = next.totalMs
    next.accountedAt = isPaused(next) ? null : now
    entering.push(next)
  }
  if (entering.length > 0) visible = [...visible, ...entering]
  if (visible.length > 0) startFrameLoop()
}

function create(variant: NotificationVariant, messageKey: string, options: NotificationOptions = {}): string | null {
  const owner = options.accountId === undefined ? currentAccountId() : options.accountId
  // A delayed answer from a session that is already gone never becomes a
  // notification: it belongs to a user who is no longer authorized here.
  if (owner !== null && owner !== currentAccountId()) return null
  const record: NotificationRecord = {
    id: `pc-notification-${++sequence}`,
    variant,
    messageKey,
    values: options.values,
    action: options.action,
    remainingMs: NOTIFICATION_DURATION_MS,
    totalMs: NOTIFICATION_DURATION_MS,
    progress: 1,
    paused: false,
    accountId: owner,
    accountedAt: null,
    pauses: new Set(),
  }
  if (visible.length < MAX_VISIBLE_NOTIFICATIONS) {
    syncModalHold()
    record.accountedAt = isPaused(record) ? null : monotonicNow()
    visible = [...visible, record]
    startFrameLoop()
  } else {
    queue = [...queue, record]
  }
  publish()
  return record.id
}

function dismiss(id: string): void {
  // Manual dismissal cancels every piece of timer work of this notification.
  if (!removeFromVisible(id)) return
  fillSlots()
  publish()
  if (visible.length === 0) stopFrameLoop()
}

function clearAll(): void {
  const dismissed = visible.map((record) => record.id)
  visible = []
  queue = []
  stopFrameLoop()
  dismissed.forEach((id) => dismissListeners.forEach((listener) => listener(id)))
  publish()
}

/**
 * Pauses or resumes one notification for one reason. A notification stays
 * paused as long as any of its reasons (hover, keyboard focus) is active, so
 * the countdown resumes exactly where it stopped.
 */
function setPause(id: string, source: string, paused: boolean): void {
  const record = visible.find((entry) => entry.id === id)
  if (!record) return
  const wasPaused = isPaused(record)
  if (paused) record.pauses.add(source)
  else record.pauses.delete(source)
  const now = monotonicNow()
  const nowPaused = isPaused(record)
  if (wasPaused !== nowPaused) {
    account(record, now, !nowPaused)
    if (!nowPaused) startFrameLoop()
    publish()
  }
}

/** Global pause (open modal dialog, hidden document). */
function setHold(source: string, active: boolean): void {
  const now = monotonicNow()
  if (active) {
    if (holds.has(source)) return
    holds.add(source)
  } else {
    if (!holds.delete(source)) return
  }
  const paused = holds.size > 0
  for (const record of visible) {
    // Accounting before switching keeps the remaining time of every paused or
    // resumed notification exactly where it was; a hold never restarts it.
    account(record, now, !paused)
  }
  if (!paused) startFrameLoop()
  publish()
}

/**
 * Connects the notification subsystem to the application environment:
 * account changes and the document visibility. Returns the cleanup of every
 * subscription. The modal hold is kept up to date by the frame loop.
 */
function watchEnvironment(): () => void {
  accountId = currentAccountId()
  const unsubscribeAccount = useAccountStore.subscribe((state) => {
    const next = state.activeAccountId ?? null
    if (next === accountId) return
    accountId = next
    // Nothing from the previous session may stay on screen or in the queue.
    clearAll()
  })

  const onVisibilityChange = () => setHold('hidden', document.visibilityState === 'hidden')
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    onVisibilityChange()
  }

  return () => {
    unsubscribeAccount()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    holds.clear()
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getVisible = (): readonly NotificationView[] => snapshot

/** Registers the renderer that must remove the toast for a dismissed id. */
const onDismiss = (listener: (id: string) => void): (() => void) => {
  dismissListeners.add(listener)
  return () => { dismissListeners.delete(listener) }
}

export const notifications = {
  success: (messageKey: string, options?: NotificationOptions) => create('success', messageKey, options),
  error: (messageKey: string, options?: NotificationOptions) => create('error', messageKey, options),
  info: (messageKey: string, options?: NotificationOptions) => create('info', messageKey, options),
  warning: (messageKey: string, options?: NotificationOptions) => create('warning', messageKey, options),
  /** Pauses a visible notification while `paused` is true (hover, focus). */
  setPause,
  dismiss,
  clearAll,
  subscribe,
  getVisible,
  onDismiss,
  watchEnvironment,
  /** Empties the store and its timer; used when a flow must start clean. */
  reset: clearAll,
}
