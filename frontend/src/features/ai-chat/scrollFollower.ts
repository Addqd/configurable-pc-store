/**
 * Smooth, coordinated autoscroll of the chat message container.
 *
 * One requestAnimationFrame loop interpolates the current scroll position towards
 * the latest bottom target with time-based easing (frame-rate independent). The
 * target is re-read every frame, so growing content simply moves the target
 * instead of starting a new animation per token.
 *
 * Only the message container itself is scrolled — never the storefront page.
 * Programmatic writes are distinguished from user scrolling by a small history
 * of written positions, so the reader's wheel, trackpad, keyboard or scrollbar
 * input is never fought: scrolling up immediately stops automatic following and
 * returning near the bottom (or sending a new message) resumes it.
 */

/** Time constant of the easing towards the bottom target. */
export const SCROLL_FOLLOW_TAU_SECONDS = 0.09
/** Distance from the bottom within which the view counts as following. */
export const SCROLL_PIN_THRESHOLD_PX = 64
/** Tolerance for comparing fractional browser scroll positions. */
const PROGRAMMATIC_TOLERANCE_PX = 1.5
/** A long frame pause never produces a huge positional jump. */
const MAX_FRAME_SECONDS = 0.05
/** How many recent programmatic writes are remembered for event matching. */
const WRITE_HISTORY_LIMIT = 24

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
  private writes: number[] = []
  private options: ScrollFollowerOptions
  private reducedMotion = false
  /** The first follow after attaching jumps to the bottom instead of animating. */
  private initialSnapPending = false

  constructor(options: ScrollFollowerOptions = {}) {
    this.options = options
  }

  /** Reduced-motion preference: follow jumps straight to the target. */
  setReducedMotion(value: boolean): void {
    this.reducedMotion = value
  }

  /** Binds the scroller and starts from its real position. */
  attach(element: HTMLElement): void {
    this.cancel()
    this.element = element
    this.position = element.scrollTop
    this.pinned = true
    this.writes = []
    this.initialSnapPending = true
  }

  detach(): void {
    this.cancel()
    this.element = null
    this.writes = []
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
   * earlier frames). Any real movement away from the bottom stops following at
   * once; coming back within the pin threshold resumes it.
   */
  handleScroll(): void {
    const element = this.element
    if (!element) return
    const top = element.scrollTop
    const index = this.findProgrammaticWrite(top)
    if (index !== -1) {
      // Drop matched and older writes: they have already been observed.
      this.writes.splice(0, index + 1)
      return
    }
    this.writes = []
    const near = isNearBottom({
      scrollTop: top,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    })
    if (near) {
      if (!this.pinned) {
        this.pinned = true
        this.position = top
        this.follow()
      }
      return
    }
    // The reader moved away from the bottom: stop immediately, never force back.
    this.pinned = false
    this.cancel()
  }

  /** Requests following the bottom if the view is still pinned. */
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
      return
    }
    if (this.isReducedMotion()) {
      this.cancel()
      this.apply(element, Math.max(0, element.scrollHeight - element.clientHeight))
      return
    }
    if (this.frame !== null) return
    this.position = element.scrollTop
    this.lastTime = null
    this.frame = requestAnimationFrame(this.step)
  }

  /** The visitor sent a message: following is intentional again. */
  pinToBottom(): void {
    this.pinned = true
    this.follow()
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
  }

  private readonly step = (now: number): void => {
    this.frame = null
    const element = this.element
    if (!element || !this.pinned) {
      this.lastTime = null
      return
    }
    const target = Math.max(0, element.scrollHeight - element.clientHeight)
    if (this.isReducedMotion()) {
      this.apply(element, target)
      this.lastTime = null
      return
    }
    const last = this.lastTime
    this.lastTime = now
    const dt = last === null ? 1 / 60 : (now - last) / 1000
    const next = easeScrollPosition(this.position, target, dt)
    this.apply(element, next)
    if (next !== target) {
      this.frame = requestAnimationFrame(this.step)
    } else {
      this.lastTime = null
    }
  }

  private apply(element: HTMLElement, value: number): void {
    const clamped = Math.max(0, value)
    this.position = clamped
    this.writes.push(clamped)
    if (this.writes.length > WRITE_HISTORY_LIMIT) this.writes.shift()
    element.scrollTop = clamped
  }

  private findProgrammaticWrite(top: number): number {
    return this.writes.findIndex(
      (written) => Math.abs(written - top) <= PROGRAMMATIC_TOLERANCE_PX,
    )
  }

  private isReducedMotion(): boolean {
    return this.reducedMotion || (this.options.reducedMotion?.() ?? false)
  }
}
