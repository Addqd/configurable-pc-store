/**
 * Coordinated reading-position follower for the chat message container.
 *
 * The follower is anchored to the REVEALED content boundary (an element ref),
 * never to the total `scrollHeight` of prematurely mounted or unrevealed
 * content. While revealed content still fits, the viewport stays stationary;
 * when the revealed bottom approaches the lower reading boundary the view
 * follows it smoothly. A manual upward scroll (even a small one) suspends
 * following immediately; returning to the bottom or sending a new message
 * resumes it. Completion never forces a jump to the bottom.
 *
 * Only the message container itself is scrolled — never the storefront page.
 */

/** Time constant of the easing towards the follow target. */
export const SCROLL_FOLLOW_TAU_SECONDS = 0.09
/** Distance from the bottom within which the view counts as following. */
export const SCROLL_PIN_THRESHOLD_PX = 64
/** Reading margin kept above the lower viewport edge while following. */
export const READING_MARGIN_PX = 24
/** Tolerance for comparing fractional browser scroll positions. */
const PROGRAMMATIC_TOLERANCE_PX = 0.6
/** Distance from the very bottom that counts as "reader reached the bottom". */
export const BOTTOM_EPSILON_PX = 1
/**
 * Distance at which the follow animation is considered converged.
 *
 * Browsers round `scrollTop` to device pixels, so an animation that keeps
 * targeting a fractional destination can oscillate within the final 1–2 px
 * forever. Reaching this threshold (or repeating an unchanged write) finishes
 * the animation with one exact final write and leaves no frame loop running.
 */
export const SCROLL_CONVERGENCE_EPSILON_PX = 1
/** Consecutive frames without measurable progress that end the animation. */
const MAX_STALLED_FRAMES = 2
/** A long frame pause never produces a huge positional jump. */
const MAX_FRAME_SECONDS = 0.05
/** How many recent programmatic writes are remembered for event matching. */
const WRITE_HISTORY_LIMIT = 24
/** Offset used when bringing the start of a new turn into view. */
const TURN_START_OFFSET_PX = 12

/** Time-based exponential easing towards a target (frame-rate independent). */
export function easeScrollPosition(
  current: number,
  target: number,
  dtSeconds: number,
  tauSeconds: number = SCROLL_FOLLOW_TAU_SECONDS,
): number {
  if (dtSeconds <= 0) return current
  if (current === target) return target
  const dt = Math.min(dtSeconds, MAX_FRAME_SECONDS)
  const factor = 1 - Math.exp(-dt / tauSeconds)
  const next = current + (target - current) * factor
  return Math.abs(target - next) < 0.5 ? target : next
}

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/** Distance between the current position and the very bottom. */
export function distanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function isNearBottom(
  metrics: ScrollMetrics,
  threshold: number = SCROLL_PIN_THRESHOLD_PX,
): boolean {
  return distanceFromBottom(metrics) <= threshold
}

/**
 * Target scroll position for the currently revealed content boundary.
 *
 * Returns 0 while the revealed content still fits inside the viewport, and
 * otherwise the smallest scroll that keeps `margin` px below the revealed
 * boundary — never the height of unrevealed content.
 */
export function computeFollowTarget(
  metrics: ScrollMetrics,
  revealedBottom: number,
  margin: number = READING_MARGIN_PX,
): number {
  // The revealed content still fits inside the viewport: stay stationary.
  if (revealedBottom <= metrics.clientHeight) return 0
  const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight)
  const desired = Math.max(0, revealedBottom - metrics.clientHeight + margin)
  return Math.min(maxScroll, desired)
}

export interface ScrollFollowerOptions {
  reducedMotion?: () => boolean
  now?: () => number
}

export class SmoothScrollFollower {
  private element: HTMLElement | null = null
  private pinned = true
  private frame: number | null = null
  private position = 0
  private lastTime: number | null = null
  private lastObservedTop = 0
  private writes: number[] = []
  /** The exact value of our most recent programmatic write, if any. */
  private lastWritten: number | null = null
  private anchorResolver: (() => HTMLElement | null) | null = null
  private options: ScrollFollowerOptions
  private reducedMotion = false
  /** The first follow after attaching jumps to the bottom instead of animating. */
  private initialSnapPending = false
  /** Consecutive animation frames that did not move the real scroll position. */
  private stalledFrames = 0

  constructor(options: ScrollFollowerOptions = {}) {
    this.options = options
  }

  /** Reduced-motion preference: follow jumps straight to the target. */
  setReducedMotion(value: boolean): void {
    this.reducedMotion = value
  }

  /**
   * Resolves the element whose bottom is the currently revealed content
   * boundary. When unset, the follower falls back to the container content end.
   */
  setAnchorResolver(resolver: (() => HTMLElement | null) | null): void {
    this.anchorResolver = resolver
  }

  /** Binds the scroller and starts from its real position. */
  attach(element: HTMLElement): void {
    this.cancel()
    this.element = element
    this.position = element.scrollTop
    this.lastObservedTop = element.scrollTop
    this.pinned = true
    this.writes = []
    this.lastWritten = null
    this.initialSnapPending = true
  }

  detach(): void {
    this.cancel()
    this.element = null
    this.writes = []
    this.lastWritten = null
    this.anchorResolver = null
  }

  get isPinned(): boolean {
    return this.pinned
  }

  /** True while interpolation frames are still scheduled. */
  get isAnimating(): boolean {
    return this.frame !== null
  }

  /**
   * Handles a real scroll event of the container.
   *
   * Events produced by our own writes are ignored (including delayed ones from
   * earlier frames). Any deliberate upward movement suspends following at once;
   * returning to the bottom resumes it.
   */
  handleScroll(): void {
    const element = this.element
    if (!element) return
    const top = element.scrollTop
    // Only an exact echo of our most recent programmatic write is ignored.
    if (this.lastWritten !== null && Math.abs(top - this.lastWritten) <= PROGRAMMATIC_TOLERANCE_PX) {
      this.lastObservedTop = top
      this.position = top
      return
    }
    // Real manual input (wheel, trackpad, scrollbar, keyboard or touch): take
    // ownership immediately. Cancel any obsolete programmatic animation BEFORE
    // it can overwrite the newer manual position with an older interpolation.
    this.writes = []
    this.lastWritten = null
    this.cancel()
    this.position = top
    const movedUp = top < this.lastObservedTop - 0.5
    this.lastObservedTop = top
    if (movedUp) {
      // Respect even a small deliberate upward scroll immediately.
      this.pinned = false
      return
    }
    const distance = Math.max(
      0,
      element.scrollHeight - element.scrollTop - element.clientHeight,
    )
    // Resume following only when the reader intentionally reaches the very
    // bottom — never merely because a proximity threshold was crossed.
    if (distance <= BOTTOM_EPSILON_PX) {
      if (!this.pinned) {
        this.pinned = true
        this.follow()
      }
      return
    }
    // Any manual movement away from the bottom suspends automatic following.
    // The next animation frame can then never pull the viewport backwards.
    this.pinned = false
  }

  /** Requests following the revealed content boundary if still pinned. */
  follow(): void {
    if (!this.pinned) return
    const element = this.element
    if (!element) return
    if (this.initialSnapPending) {
      // Opening the chat (or restoring a conversation) shows the latest turn
      // immediately; history is never replayed with an animated scroll.
      this.initialSnapPending = false
      this.cancel()
      this.apply(element, Math.max(0, element.scrollHeight - element.clientHeight))
      this.lastObservedTop = element.scrollTop
      return
    }
    const target = this.currentTarget(element)
    if (this.isReducedMotion()) {
      this.cancel()
      if (target > element.scrollTop) {
        this.apply(element, target)
        this.lastObservedTop = element.scrollTop
      }
      return
    }
    if (this.frame !== null) return
    if (target <= element.scrollTop + 0.25) {
      // Revealed content still fits or is already visible: stay stationary and
      // leave no animation loop running. Synchronize the internal position with
      // the real browser scrollTop (which may clamp our previous write).
      this.cancel()
      this.position = element.scrollTop
      this.lastWritten = element.scrollTop
      return
    }
    this.position = element.scrollTop
    this.lastTime = null
    this.stalledFrames = 0
    this.frame = requestAnimationFrame(this.step)
  }

  /** The visitor sent a message: following is intentional again. */
  pinToBottom(): void {
    this.pinned = true
    this.initialSnapPending = false
    const element = this.element
    if (!element) return
    this.cancel()
    this.apply(element, Math.max(0, element.scrollHeight - element.clientHeight))
    this.lastObservedTop = element.scrollTop
  }

  /**
   * Brings the beginning of a new turn into a comfortable visible position
   * (user message + thinking indicator), preserving the response start anchor.
   */
  pinTurnStart(turnElement: HTMLElement): void {
    const element = this.element
    if (!element) return
    this.initialSnapPending = false
    this.pinned = true
    this.cancel()
    const scrollerRect = element.getBoundingClientRect()
    const turnRect = turnElement.getBoundingClientRect()
    const turnTop = element.scrollTop + (turnRect.top - scrollerRect.top)
    const target = Math.max(0, turnTop - TURN_START_OFFSET_PX)
    this.apply(element, target)
    this.lastObservedTop = element.scrollTop
  }

  /** Content or container geometry changed (text, cards, images, composer). */
  noteContentChanged(): void {
    this.follow()
  }

  cancel(): void {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame)
      this.frame = null
    }
    this.lastTime = null
    this.stalledFrames = 0
  }

  private currentTarget(element: HTMLElement): number {
    const anchor = this.anchorResolver?.() ?? null
    if (!anchor) {
      return Math.max(0, element.scrollHeight - element.clientHeight)
    }
    const scrollerRect = element.getBoundingClientRect()
    const anchorRect = anchor.getBoundingClientRect()
    const revealedBottom = element.scrollTop + (anchorRect.bottom - scrollerRect.top)
    return computeFollowTarget(
      {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      },
      revealedBottom,
    )
  }

  private readonly step = (now: number): void => {
    this.frame = null
    const element = this.element
    if (!element || !this.pinned) {
      this.lastTime = null
      return
    }
    // Our last write must still be the actual browser position. If a manual
    // input moved scrollTop between frames, never overwrite it with an older
    // interpolated value: synchronize with the real position and stop.
    if (
      this.lastWritten !== null &&
      Math.abs(element.scrollTop - this.lastWritten) > PROGRAMMATIC_TOLERANCE_PX
    ) {
      this.cancel()
      this.lastWritten = null
      this.position = element.scrollTop
      this.lastObservedTop = element.scrollTop
      const distance = Math.max(
        0,
        element.scrollHeight - element.scrollTop - element.clientHeight,
      )
      if (distance > BOTTOM_EPSILON_PX) this.pinned = false
      return
    }
    const target = Math.max(element.scrollTop, this.currentTarget(element))
    if (this.isReducedMotion()) {
      if (target > element.scrollTop + 0.25) {
        this.apply(element, target)
        this.lastObservedTop = element.scrollTop
      }
      this.lastTime = null
      return
    }
    const last = this.lastTime
    this.lastTime = now
    const dt = last === null ? 1 / 60 : (now - last) / 1000
    // Finite convergence: browser scroll coordinates are rounded, so the last
    // pixel(s) are recognized as reached instead of being retried forever.
    if (target - element.scrollTop <= SCROLL_CONVERGENCE_EPSILON_PX) {
      if (target > element.scrollTop) this.apply(element, target)
      this.lastObservedTop = element.scrollTop
      this.stalledFrames = 0
      this.lastTime = null
      return
    }
    const eased = easeScrollPosition(this.position, target, dt)
    // Never move the viewport upward/backwards against newer manual position.
    const next = Math.max(element.scrollTop, eased)
    if (next > element.scrollTop + 0.01) {
      const before = element.scrollTop
      this.apply(element, next)
      this.lastObservedTop = element.scrollTop
      // Progress is measured on the REAL position: a write that rounds to the
      // same device pixel is a stalled frame, not progress.
      this.stalledFrames =
        element.scrollTop > before + 0.01 ? 0 : this.stalledFrames + 1
    } else {
      // No measurable progress (rounded write or sub-pixel step): count it and
      // finish definitively instead of oscillating near the destination.
      this.stalledFrames += 1
    }
    if (
      this.stalledFrames >= MAX_STALLED_FRAMES ||
      target - element.scrollTop <= SCROLL_CONVERGENCE_EPSILON_PX
    ) {
      if (target > element.scrollTop) this.apply(element, target)
      this.lastObservedTop = element.scrollTop
      this.stalledFrames = 0
      this.lastTime = null
      return
    }
    this.frame = requestAnimationFrame(this.step)
  }

  private apply(element: HTMLElement, value: number): void {
    const clamped = Math.max(0, value)
    this.writes.push(clamped)
    if (this.writes.length > WRITE_HISTORY_LIMIT) this.writes.shift()
    element.scrollTop = clamped
    // The browser may clamp or round the value: remember the ACTUAL scrollTop
    // so a later frame or scroll event never mistakes clamping for manual input
    // and never re-writes an older interpolated position.
    const actual = element.scrollTop
    this.position = actual
    this.lastWritten = actual
  }

  private isReducedMotion(): boolean {
    return this.reducedMotion || (this.options.reducedMotion?.() ?? false)
  }
}
