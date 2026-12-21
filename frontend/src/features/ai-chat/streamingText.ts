import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * Presentation layer for incoming model text (ChatGPT-like live reveal).
 *
 * Three coordinated layers:
 *
 * A. **Authoritative buffer** — the complete answer always lives in the chat
 *    store; this module only decides how many graphemes are currently painted.
 *    Incoming AG-UI deltas are not queued or reordered here.
 * B. **Adaptive visual reveal** — one bounded requestAnimationFrame loop per
 *    active response reveals small natural grapheme-safe fragments. Pacing
 *    adapts to incoming speed and backlog; network completion is separate from
 *    visual completion (the remainder is revealed with a bounded catch-up
 *    instead of an abrupt full flush).
 * C. **Motion appearance** — newly introduced Markdown blocks get a lightweight
 *    opacity animation (see `AIAnswerCard`/`RevealBlocks`); already revealed
 *    content keeps stable identities and never animates again.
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
/** A single frame never reveals more than this fraction of the buffered backlog. */
export const REVEAL_MAX_FRAME_FRACTION = 0.08
/** Same bound after network completion. */
export const REVEAL_FLUSH_MAX_FRAME_FRACTION = 0.15

/**
 * Next number of revealed graphemes for one animation frame.
 * Pure and deterministic: the same inputs always produce the same output.
 */
export function advanceReveal(
  shown: number,
  target: number,
  dtSeconds: number,
  streaming: boolean,
): number {
  if (target <= shown) return Math.max(0, target)
  if (dtSeconds <= 0) return shown
  const dt = Math.min(dtSeconds, REVEAL_MAX_FRAME_SECONDS)
  const backlog = target - shown
  const base = streaming ? REVEAL_BASE_CHARS_PER_SECOND : REVEAL_FLUSH_CHARS_PER_SECOND
  const tau = streaming ? REVEAL_CATCHUP_TAU_SECONDS : REVEAL_FLUSH_TAU_SECONDS
  const rate = base + backlog / tau
  const rateCap = streaming
    ? REVEAL_STREAM_MAX_CHARS_PER_SECOND
    : REVEAL_FLUSH_MAX_CHARS_PER_SECOND
  const fraction = streaming
    ? REVEAL_MAX_FRAME_FRACTION
    : REVEAL_FLUSH_MAX_FRAME_FRACTION
  const capacity = Math.min(
    rate * dt,
    rateCap * dt,
    Math.max(16, Math.floor(backlog * fraction)) + 1,
  )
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

/**
 * Split revealed Markdown into stable block fragments at blank lines.
 *
 * Completed blocks are frozen; only the trailing block grows. Splitting on
 * blank lines preserves paragraphs, lists, tables and headings as valid
 * Markdown units while giving every completed block a stable React identity.
 */
export function splitRevealBlocks(displayed: string, hasMore: boolean): RevealBlock[] {
  if (!displayed) return []
  const normalized = displayed.replace(/\r\n/g, '\n')
  const parts = normalized.split(/\n{2,}/)
  const blocks: RevealBlock[] = []
  let offset = 0
  for (let index = 0; index < parts.length; index += 1) {
    const text = parts[index]
    const start = normalized.indexOf(text, offset)
    offset = start + text.length
    if (!text) continue
    const isLast = index === parts.length - 1
    blocks.push({
      // Position-based stable identity: a growing active block keeps its DOM
      // node instead of remounting on every delta.
      key: `block-${blocks.length}`,
      text,
      active: isLast && hasMore,
    })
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
  const graphemes = useMemo(() => splitGraphemes(text), [text])
  const target = graphemes.length

  // A message that mounts with content already present (restored history, a
  // reopened chat) is shown in full: no replay of old answers.
  const [shown, setShown] = useState(target)
  const shownRef = useRef(shown)
  const targetRef = useRef(target)
  const streamingRef = useRef(streaming)
  const frameRef = useRef<number | null>(null)
  const lastTimeRef = useRef<number | null>(null)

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
  return graphemes.slice(0, shown).join('')
}
