import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * Presentation layer for incoming model text (ChatGPT-like live reveal).
 *
 * Three coordinated layers:
 *
 * A. **Authoritative buffer** — the complete answer always lives in the chat
 *    store; this module only decides how many graphemes are currently painted.
 *    Incoming AG-UI deltas are not queued or reordered here. Grapheme
 *    segmentation is incremental: only the appended tail is segmented, so a
 *    long streamed answer costs O(n) in total instead of O(n²).
 * B. **Adaptive visual reveal** — one bounded requestAnimationFrame loop per
 *    active response reveals small grapheme-safe fragments. Pacing adapts to
 *    incoming speed and backlog and stays frame-rate independent: a low FPS
 *    advances by the real elapsed time (bounded by a per-frame cap), so the
 *    reveal never becomes progressively slower at low frame rates. A long frame
 *    pause (hidden tab) never produces a huge jump.
 * C. **Motion appearance** — newly introduced Markdown blocks get a lightweight
 *    opacity animation (see `AIAnswerCard`/`RevealBlocks`); already revealed
 *    content keeps stable identities and is memoized, so it neither re-parses
 *    nor re-animates.
 *
 * Reduced motion shows the complete text immediately. A restored/reopened
 * message starts fully displayed and is never replayed.
 */

/** Baseline reveal rate for smooth, already-paced streaming (graphemes/s). */
export const REVEAL_BASE_CHARS_PER_SECOND = 400
/** Time constant of the adaptive catch-up for buffered chunks while streaming. */
export const REVEAL_CATCHUP_TAU_SECONDS = 0.35
/** Baseline rate after network completion (bounded catch-up, never instant). */
export const REVEAL_FLUSH_CHARS_PER_SECOND = 700
/** Time constant of the bounded catch-up after the network stream has ended. */
export const REVEAL_FLUSH_TAU_SECONDS = 0.5
/** Maximum visual reveal rate after completion so long answers stay responsive. */
export const REVEAL_FLUSH_MAX_CHARS_PER_SECOND = 1800
/** Maximum visual reveal rate while the provider is still streaming. */
export const REVEAL_STREAM_MAX_CHARS_PER_SECOND = 1200
/** A long frame pause (background tab) never reveals a huge block at once. */
export const REVEAL_MAX_FRAME_SECONDS = 0.05
/**
 * Frames slower than this are treated as a pause rather than as an extreme
 * frame rate: real elapsed time is used up to this ceiling so a slow device
 * keeps a bounded reveal time, while a hidden tab never dumps the backlog.
 */
export const REVEAL_SLOW_FRAME_CEILING_SECONDS = 0.25
/**
 * Per-second decay rate of the remaining backlog (tail pacing).
 *
 * Expressed per SECOND rather than per frame so a lower frame rate reveals the
 * same amount of text in the same wall-clock time instead of decaying the
 * backlog more slowly. A small tail is revealed at once.
 */
export const REVEAL_BACKLOG_DECAY_PER_SECOND = 3
/** Backlogs at or below this size are revealed completely (tail snap). */
export const REVEAL_TAIL_SNAP_CHARS = 16

/**
 * Next number of revealed graphemes for one animation frame.
 * Pure and deterministic: the same inputs always produce the same output.
 *
 * Frame-rate independence: a normal low frame rate (for example 10–20 FPS)
 * advances by its real elapsed time, so the wall-clock reveal duration does not
 * grow as the frame rate drops. Only a genuine pause (hidden tab) is clamped.
 */
export function advanceReveal(
  shown: number,
  target: number,
  dtSeconds: number,
  streaming: boolean,
): number {
  if (target <= shown) return Math.max(0, target)
  if (dtSeconds <= 0) return shown
  const backlog = target - shown
  if (backlog <= REVEAL_TAIL_SNAP_CHARS) return target
  const dt =
    dtSeconds <= REVEAL_SLOW_FRAME_CEILING_SECONDS
      ? dtSeconds
      : REVEAL_MAX_FRAME_SECONDS
  const base = streaming ? REVEAL_BASE_CHARS_PER_SECOND : REVEAL_FLUSH_CHARS_PER_SECOND
  const tau = streaming ? REVEAL_CATCHUP_TAU_SECONDS : REVEAL_FLUSH_TAU_SECONDS
  const rate = base + backlog / tau
  const rateCap = streaming
    ? REVEAL_STREAM_MAX_CHARS_PER_SECOND
    : REVEAL_FLUSH_MAX_CHARS_PER_SECOND
  // Time-based backlog decay: identical wall-clock pacing at any frame rate.
  const tailAllowance = Math.max(
    1,
    backlog * REVEAL_BACKLOG_DECAY_PER_SECOND * dt,
  )
  const capacity = Math.min(rate * dt, rateCap * dt, tailAllowance + 1)
  if (backlog <= capacity) return target
  return shown + Math.max(1, Math.floor(capacity))
}

/** Grapheme-safe segmentation: emoji/surrogate pairs/combining marks stay intact. */
export function splitGraphemes(text: string): string[] {
  if (!text) return []
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locale?: string,
        options?: { granularity: 'grapheme' },
      ) => { segment: (value: string) => Iterable<{ segment: string }> }
    }
  ).Segmenter
  if (typeof Segmenter === 'function') {
    try {
      const segmenter = new Segmenter(undefined, { granularity: 'grapheme' })
      const result: string[] = []
      for (const item of segmenter.segment(text)) result.push(item.segment)
      return result
    } catch {
      // Fall through to code-point segmentation.
    }
  }
  return Array.from(text)
}

interface GraphemeCache {
  text: string
  graphemes: string[]
}

/**
 * Append-only grapheme cache: only the appended tail is segmented.
 *
 * The last cached grapheme is re-segmented together with the tail because a
 * combining mark or ZWJ sequence may arrive in a later delta.
 */
export function extendGraphemes(
  cache: GraphemeCache | null,
  text: string,
): GraphemeCache {
  if (cache && cache.text === text) return cache
  if (cache && text.startsWith(cache.text)) {
    const appended = text.slice(cache.text.length)
    if (!appended) return cache
    const graphemes = cache.graphemes
    if (graphemes.length === 0) {
      return { text, graphemes: splitGraphemes(appended) }
    }
    const tail = graphemes.pop() as string
    const resegmented = splitGraphemes(tail + appended)
    graphemes.push(...resegmented)
    cache.text = text
    return cache
  }
  return { text, graphemes: splitGraphemes(text) }
}

export interface RevealBlock {
  /**
   * Stable identity derived from the block's position in the answer. Completed
   * blocks keep their key (and DOM node) while later text is revealed.
   */
  key: string
  text: string
  /** True for the last, still-growing block of the displayed prefix. */
  active: boolean
}

/** Incremental cache for `splitRevealBlocks` (completed blocks stay frozen). */
export interface RevealBlocksCache {
  frozenPrefix: string
  frozenBlocks: RevealBlock[]
}

export function createRevealBlocksCache(): RevealBlocksCache {
  return { frozenPrefix: '', frozenBlocks: [] }
}

/**
 * Split revealed Markdown into stable block fragments at blank lines.
 *
 * Completed blocks are frozen; only the trailing block grows. Splitting on
 * blank lines preserves paragraphs, lists, tables and headings as valid
 * Markdown units while giving every completed block a stable React identity.
 * With a cache only the growing tail is re-scanned.
 */
export function splitRevealBlocks(
  displayed: string,
  hasMore: boolean,
  cache?: RevealBlocksCache | null,
): RevealBlock[] {
  if (!displayed) return []
  const normalized = displayed.replace(/\r\n/g, '\n')
  const blocks: RevealBlock[] = []
  let scanFrom = 0
  if (
    cache &&
    cache.frozenPrefix.length > 0 &&
    cache.frozenBlocks.length > 0 &&
    normalized.startsWith(cache.frozenPrefix)
  ) {
    blocks.push(...cache.frozenBlocks)
    scanFrom = cache.frozenPrefix.length
  }
  const separator = /\n{2,}/g
  separator.lastIndex = scanFrom
  let start = scanFrom
  for (;;) {
    const match = separator.exec(normalized)
    const end = match ? match.index : normalized.length
    const text = normalized.slice(start, end)
    if (text) {
      blocks.push({ key: `block-${blocks.length}`, text, active: false })
    }
    if (!match) break
    start = match.index + match[0].length
  }
  if (cache && blocks.length >= 2) {
    const lastBlock = blocks[blocks.length - 1]
    // Everything before the trailing block is complete: it ended at a blank
    // line and can never change while the answer only grows.
    cache.frozenBlocks = blocks.slice(0, -1).map((block) => ({ ...block, active: false }))
    cache.frozenPrefix = normalized.slice(0, normalized.length - lastBlock.text.length)
  }
  const lastIndex = blocks.length - 1
  if (lastIndex >= 0) {
    blocks[lastIndex] = { ...blocks[lastIndex], active: hasMore }
  }
  return blocks
}

/**
 * Characters (graphemes) of `text` that are currently displayed.
 *
 * @param text authoritative text (never modified)
 * @param streaming true while the model/network is still producing this answer
 * @param reduceMotion when true the full text is shown with no interpolation
 */
export function useStreamingText(text: string, streaming: boolean, reduceMotion: boolean): string {
  // Incremental segmentation: only the appended delta is segmented.
  const cacheRef = useRef<GraphemeCache | null>(null)
  const graphemes = useMemo(() => {
    cacheRef.current = extendGraphemes(cacheRef.current, text)
    return cacheRef.current.graphemes
  }, [text])
  const target = graphemes.length

  // A message that mounts with content already present (restored history, a
  // reopened chat) is shown in full: no replay of old answers.
  const [shown, setShown] = useState(target)
  const shownRef = useRef(shown)
  const targetRef = useRef(target)
  const streamingRef = useRef(streaming)
  const frameRef = useRef<number | null>(null)
  const lastTimeRef = useRef<number | null>(null)
  // Incremental painted prefix: extends by the newly revealed graphemes only.
  const prefixRef = useRef<{ count: number; text: string }>({ count: 0, text: '' })

  useEffect(() => {
    targetRef.current = target
    streamingRef.current = streaming
    if (reduceMotion) {
      if (shownRef.current !== target) {
        shownRef.current = target
        setShown(target)
      }
      return
    }
    if (shownRef.current === target) {
      // Nothing to reveal: keep the loop idle so a settled message costs nothing.
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      lastTimeRef.current = null
      return
    }
    // The authoritative text can only grow; if it shrank (a reset) snap to it.
    if (shownRef.current > target) {
      shownRef.current = target
      setShown(target)
      return
    }
    if (frameRef.current !== null) return

    const tick = (now: number) => {
      frameRef.current = null
      const last = lastTimeRef.current
      lastTimeRef.current = now
      const dt = last === null ? 1 / 60 : (now - last) / 1000
      const next = advanceReveal(shownRef.current, targetRef.current, dt, streamingRef.current)
      if (next !== shownRef.current) {
        shownRef.current = next
        setShown(next)
      }
      if (next < targetRef.current) {
        frameRef.current = requestAnimationFrame(tick)
      } else {
        lastTimeRef.current = null
      }
    }
    lastTimeRef.current = null
    frameRef.current = requestAnimationFrame(tick)
  }, [target, streaming, reduceMotion])

  // Unmount / conversation reset: never leave a frame loop behind.
  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    },
    [],
  )

  if (reduceMotion || shown >= target) return text
  const visible = Math.max(0, Math.min(shown, target))
  const prefix = prefixRef.current
  if (visible >= prefix.count && prefix.text.length > 0) {
    prefixRef.current = {
      count: visible,
      text: prefix.text + graphemes.slice(prefix.count, visible).join(''),
    }
  } else {
    prefixRef.current = { count: visible, text: graphemes.slice(0, visible).join('') }
  }
  return prefixRef.current.text
}
