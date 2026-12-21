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
const PROGRAMMATIC_TOLERANCE_PX = 1.5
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
  private anchorResolver: (() => HTMLElement | null) | null = null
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
    this.initialSnapPending = true
  }

  detach(): void {
    this.cancel()
    this.element = null
    this.writes = []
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
    const index = this.findProgrammaticWrite(top)
    if (index !== -1) {
      this.writes.splice(0, index + 1)
      this.lastObservedTop = top
      return
    }
    this.writes = []
    const movedUp = top < this.lastObservedTop - 0.5
    this.lastObservedTop = top
    if (movedUp) {
      // Respect even a small deliberate upward scroll immediately.
      this.pinned = false
      this.cancel()
      return
    }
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
    // Manual scrolling away from the bottom: follow only if the reader is
    // actually at the bottom; never fight wheel, keyboard or scrollbar.
    this.pinned = false
    this.cancel()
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
    // Scheduling a frame while the revealed content still fits never moves the
    // viewport: the frame clamps the target to the current position and stops.
    this.position = element.scrollTop
    this.lastTime = null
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
    const target = Math.max(element.scrollTop, this.currentTarget(element))
    if (this.isReducedMotion()) {
      this.apply(element, target)
      this.lastTime = null
      this.lastObservedTop = element.scrollTop
      return
    }
    const last = this.lastTime
    this.lastTime = now
    const dt = last === null ? 1 / 60 : (now - last) / 1000
    const next = easeScrollPosition(this.position, target, dt)
    this.apply(element, next)
    this.lastObservedTop = element.scrollTop
    if (Math.abs(next - target) > 0.5) {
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
