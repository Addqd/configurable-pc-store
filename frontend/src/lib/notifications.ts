import { currentSessionIdentity, useAccountStore, type SessionIdentity } from '../stores/accountStore'

/**
 * Central notification API, lifecycle and session isolation.
 *
 * One module owns every notification of the application: the visible list, the
 * FIFO queue, the ONE authoritative deadline per notification, the dismissal and
 * the session scope. Feature components and hooks only call
 * `notifications.success/error/info/warning`; they never talk to the toast
 * renderer, never start their own timer and never stack a second countdown on
 * top of it.
 *
 * Timing model
 * ------------
 * A notification gets its deadline exactly once, when it is promoted into a
 * visible slot:
 *
 * ```text
 * deadline  = performance.now() + 5000
 * remaining = max(0, deadline - performance.now())
 * progress  = remaining / 5000
 * ```
 *
 * The rendered bar and the dismissal are both derived from that deadline, so
 * they can never disagree. Nothing pauses, restarts or extends it: hovering,
 * moving keyboard focus into the card, opening a modal dialog, changing the
 * theme, navigating between routes or hiding the document all leave the deadline
 * untouched. A hidden tab only makes the browser throttle its scheduling, so
 * already expired deadlines are reconciled the moment the document is visible
 * again instead of presenting a card whose time is over.
 *
 * Dismissal model
 * ---------------
 * At the deadline all timer work for the card stops and Sonner's exit animation
 * starts. The last presentation snapshot stays in the store for the documented
 * exit duration, so the card keeps its content while it disappears and a queued
 * notification takes the slot only afterwards. An invalidated session is the one
 * exception: its private content disappears immediately, without an animation.
 */

export const NOTIFICATION_DURATION_MS = 5000
/** Approved limit: three fully readable cards; everything else waits in line. */
export const MAX_VISIBLE_NOTIFICATIONS = 3
/**
 * Exit animation of the installed Sonner version (2.0.8): the toast is removed
 * `TIME_BEFORE_UNMOUNT = 200` ms after its dismissal command. The presentation
 * snapshot has to survive exactly that window.
 */
export const NOTIFICATION_EXIT_MS = 200

export type NotificationVariant = 'success' | 'error' | 'info' | 'warning'

/** `live` counts down, `exiting` is kept only for the exit animation. */
export type NotificationPhase = 'live' | 'exiting'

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
   * Session the result belongs to, captured before the operation started.
   *
   * `null` marks an intentionally public notification: one that carries no
   * private data and may outlive a session change. There is deliberately no
   * "current session" default — a private result without a captured session must
   * never be attributed to whoever happens to be logged in when it arrives.
   */
  session: SessionIdentity | null
}

export interface NotificationView {
  id: string
  variant: NotificationVariant
  messageKey: string
  values?: Record<string, unknown>
  action?: NotificationAction
  /** Remaining display time in milliseconds, derived from the deadline. */
  remainingMs: number
  /** Total display time in milliseconds. */
  totalMs: number
  /** `remainingMs / totalMs`, in the 0..1 range. */
  progress: number
  phase: NotificationPhase
}

interface NotificationRecord {
  id: string
  variant: NotificationVariant
  messageKey: string
  values?: Record<string, unknown>
  action?: NotificationAction
  session: SessionIdentity | null
}

interface VisibleEntry {
  record: NotificationRecord
  /** Moment this notification became visible. */
  startedAt: number
  /** The one authoritative end of this notification's countdown. */
  deadline: number
  phase: NotificationPhase
  /** Scheduled dismissal at `deadline`. */
  expiry: ReturnType<typeof setTimeout> | null
  /** Removal of the presentation snapshot once the exit animation is over. */
  release: ReturnType<typeof setTimeout> | null
}

let sequence = 0
let visible: VisibleEntry[] = []
let queue: NotificationRecord[] = []
let frame: number | null = null
let snapshot: readonly NotificationView[] = []
const listeners = new Set<() => void>()
const dismissListeners = new Set<(id: string) => void>()

const monotonicNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()

/** True while `captured` still describes the current session. */
function isCurrentSession(captured: SessionIdentity): boolean {
  const current = currentSessionIdentity()
  return captured.accountId === current.accountId && captured.generation === current.generation
}

const remainingOf = (entry: VisibleEntry, now: number): number =>
  entry.phase === 'exiting' ? 0 : Math.max(0, entry.deadline - now)

function viewOf(entry: VisibleEntry, now: number): NotificationView {
  const remainingMs = remainingOf(entry, now)
  return {
    id: entry.record.id,
    variant: entry.record.variant,
    messageKey: entry.record.messageKey,
    values: entry.record.values,
    action: entry.record.action,
    remainingMs,
    totalMs: NOTIFICATION_DURATION_MS,
    progress: remainingMs / NOTIFICATION_DURATION_MS,
    phase: entry.phase,
  }
}

function publish(now: number = monotonicNow()): void {
  snapshot = visible.map((entry) => viewOf(entry, now))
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

/** The frame loop only runs while at least one card is counting down. */
function refreshLoop(): void {
  if (visible.some((entry) => entry.phase === 'live')) startFrameLoop()
  else stopFrameLoop()
}

/** Repaints the running countdowns and dismisses whatever reached its deadline. */
function tick(): void {
  frame = null
  const now = monotonicNow()
  for (const entry of visible) {
    if (entry.phase === 'live' && entry.deadline <= now) beginExit(entry)
  }
  publish(now)
  refreshLoop()
}

function stopTimers(entry: VisibleEntry): void {
  if (entry.expiry !== null) {
    clearTimeout(entry.expiry)
    entry.expiry = null
  }
  if (entry.release !== null) {
    clearTimeout(entry.release)
    entry.release = null
  }
}

/** A queued record gets its deadline only now: it is readable from this moment. */
function newVisibleEntry(record: NotificationRecord, startedAt: number): VisibleEntry {
  return {
    record,
    startedAt,
    deadline: startedAt + NOTIFICATION_DURATION_MS,
    phase: 'live',
    expiry: null,
    release: null,
  }
}

/** Dismisses the card when `deadline` is reached, independently of the frame rate. */
function scheduleExpiry(entry: VisibleEntry): void {
  const id = entry.record.id
  entry.expiry = setTimeout(() => expire(id), Math.max(0, entry.deadline - monotonicNow()))
}

function expire(id: string): void {
  const entry = visible.find((item) => item.record.id === id)
  if (!entry || entry.phase !== 'live') return
  entry.expiry = null
  const now = monotonicNow()
  if (now < entry.deadline) {
    // A timer that fired early waits for the same deadline; it never starts a
    // second countdown next to the authoritative one.
    entry.expiry = setTimeout(() => expire(id), entry.deadline - now)
    return
  }
  beginExit(entry)
  publish(now)
}

/**
 * Ends the countdown and hands the card to the exit animation.
 *
 * Timer work stops here and the record stays in the snapshot for the documented
 * exit duration, so the card keeps its content while it disappears.
 */
function beginExit(entry: VisibleEntry): void {
  if (entry.phase === 'exiting') return
  entry.phase = 'exiting'
  stopTimers(entry)
  const id = entry.record.id
  entry.release = setTimeout(() => release(id), NOTIFICATION_EXIT_MS)
  dismissListeners.forEach((listener) => listener(id))
  refreshLoop()
}

/** Drops the finished presentation snapshot and lets the queue take the slot. */
function release(id: string): void {
  const entry = visible.find((item) => item.record.id === id)
  if (!entry) return
  stopTimers(entry)
  visible = visible.filter((item) => item.record.id !== id)
  promoteQueued()
  refreshLoop()
  publish()
}

/** Moves queued notifications into the free slots; their deadline starts now. */
function promoteQueued(): void {
  if (queue.length === 0) return
  const now = monotonicNow()
  const promoted: VisibleEntry[] = []
  while (visible.length + promoted.length < MAX_VISIBLE_NOTIFICATIONS && queue.length > 0) {
    const record = queue[0]!
    queue = queue.slice(1)
    promoted.push(newVisibleEntry(record, now))
  }
  if (promoted.length === 0) return
  visible = [...visible, ...promoted]
  promoted.forEach(scheduleExpiry)
  startFrameLoop()
}

function create(
  variant: NotificationVariant,
  messageKey: string,
  options: NotificationOptions,
): string | null {
  const { session } = options
  // A delayed answer of a session that is already gone never becomes a
  // notification: it belongs to a user who is no longer authorized here, even
  // when the same account has logged in again in the meantime.
  if (session !== null && !isCurrentSession(session)) return null
  const record: NotificationRecord = {
    id: `pc-notification-${++sequence}`,
    variant,
    messageKey,
    values: options.values,
    action: options.action,
    session,
  }
  if (visible.length < MAX_VISIBLE_NOTIFICATIONS) {
    const entry = newVisibleEntry(record, monotonicNow())
    visible = [...visible, entry]
    scheduleExpiry(entry)
    startFrameLoop()
  } else {
    queue = [...queue, record]
  }
  publish()
  return record.id
}

/** Manual dismissal: the same exit animation a finished countdown uses. */
function dismiss(id: string): void {
  const entry = visible.find((item) => item.record.id === id)
  // An already exiting card is never dismissed (or cleaned up) a second time.
  if (!entry || entry.phase === 'exiting') return
  beginExit(entry)
  publish()
}

/**
 * Removes every notification at once, without an exit animation.
 *
 * Used when the session these notifications belong to is invalidated: private
 * content must not linger on screen, so the records leave the store immediately.
 */
function clearAll(): void {
  const ids = visible.map((entry) => entry.record.id)
  visible.forEach(stopTimers)
  visible = []
  queue = []
  stopFrameLoop()
  ids.forEach((id) => dismissListeners.forEach((listener) => listener(id)))
  publish()
}

/**
 * Re-aligns the countdowns with the real clock.
 *
 * A background tab throttles timers and stops animation frames, so returning to
 * the document must dismiss everything whose deadline already passed instead of
 * presenting it as if it had just appeared — and must never hand time back.
 */
function reconcile(): void {
  const now = monotonicNow()
  for (const entry of visible) {
    if (entry.phase === 'live' && entry.deadline <= now) beginExit(entry)
  }
  publish(now)
  refreshLoop()
}

/**
 * Connects the subsystem to the application environment: the session identity
 * and the document visibility.
 *
 * The identity subscription ends the current notifications as soon as either the
 * account or its session generation changes — a logout followed by a login into
 * the same account is two different sessions. The visibility listener only
 * reconciles already expired deadlines; it never pauses a countdown.
 *
 * The returned function is the actual teardown of the subsystem: animation
 * frames, scheduled callbacks, visible/queued/exiting records, the renderer's
 * toasts and every subscription.
 */
function watchEnvironment(): () => void {
  let identity = currentSessionIdentity()
  const unsubscribeAccount = useAccountStore.subscribe(() => {
    const next = currentSessionIdentity()
    if (next.accountId === identity.accountId && next.generation === identity.generation) return
    identity = next
    // Nothing from the previous session may stay on screen, in the queue or in
    // the middle of its exit animation.
    clearAll()
  })

  const onVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'hidden') return
    reconcile()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)

  return () => {
    unsubscribeAccount()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
    clearAll()
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getVisible = (): readonly NotificationView[] => snapshot

/** Registers the renderer that must dismiss the Sonner toast for a given id. */
const onDismiss = (listener: (id: string) => void): (() => void) => {
  dismissListeners.add(listener)
  return () => { dismissListeners.delete(listener) }
}

export const notifications = {
  success: (messageKey: string, options: NotificationOptions) => create('success', messageKey, options),
  error: (messageKey: string, options: NotificationOptions) => create('error', messageKey, options),
  info: (messageKey: string, options: NotificationOptions) => create('info', messageKey, options),
  warning: (messageKey: string, options: NotificationOptions) => create('warning', messageKey, options),
  dismiss,
  clearAll,
  subscribe,
  getVisible,
  onDismiss,
  watchEnvironment,
  /** Empties the store and its timers; used when a flow must start clean. */
  reset: clearAll,
}
