import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * Presentation layer for incoming model text.
 *
 * The authoritative answer text always lives in the chat store; this module only
 * decides how many characters of it are currently painted. It is a single bounded
 * requestAnimationFrame loop (never one timer per token or per character):
 *
 *  - while the stream is active the reveal rate adapts to the buffered backlog,
 *    so a provider that already streams smoothly is shown immediately while a
 *    large incoming chunk is spread over a few frames instead of popping in;
 *  - once the stream ends (finish, fail or cancel) the remaining buffer is
 *    flushed within a few frames;
 *  - the displayed string is always an exact prefix of the authoritative text,
 *    advanced by code points so surrogate pairs/emoji are never split;
 *  - a restored / reopened message starts fully displayed and is never replayed.
 */

/** Baseline reveal rate for smooth, already-paced streaming. */
export const REVEAL_BASE_CHARS_PER_SECOND = 400
/** Time constant of the adaptive catch-up for buffered chunks. */
export const REVEAL_CATCHUP_TAU_SECONDS = 0.35
/** Baseline rate while flushing the remainder after the stream has ended. */
export const REVEAL_FLUSH_CHARS_PER_SECOND = 1200
/** Time constant of the flush after the stream has ended. */
export const REVEAL_FLUSH_TAU_SECONDS = 0.06
/** A long frame pause (background tab) never reveals a huge block at once. */
export const REVEAL_MAX_FRAME_SECONDS = 0.05
/** A single frame never reveals more than this fraction of the buffered backlog. */
export const REVEAL_MAX_FRAME_FRACTION = 0.08

/**
 * Next number of revealed code points for one animation frame.
 *
 * Pure and deterministic: the same inputs always produce the same output, which
 * is what makes the reveal testable without React.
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
  // Adaptive capacity: a small backlog is revealed in the very next frame, a
  // large chunk is spread proportionally to its size.
  const capacity = Math.min(
    (base + backlog / tau) * dt,
    // While the model is still producing, no frame takes more than a small
    // slice of the buffer; after the stream ends the remainder flushes promptly.
    streaming
      ? Math.max(16, Math.floor(backlog * REVEAL_MAX_FRAME_FRACTION)) + 1
      : Number.POSITIVE_INFINITY,
  )
  if (backlog <= capacity) return target
  return shown + Math.max(1, Math.floor(capacity))
}

/**
 * Characters of `text` that are currently displayed.
 *
 * @param text authoritative text (never modified)
 * @param streaming true while the model is still producing this answer
 * @param reduceMotion when true the full text is shown with no interpolation
 */
export function useStreamingText(text: string, streaming: boolean, reduceMotion: boolean): string {
  const codePoints = useMemo(() => Array.from(text), [text])
  const target = codePoints.length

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
  return codePoints.slice(0, shown).join('')
}
