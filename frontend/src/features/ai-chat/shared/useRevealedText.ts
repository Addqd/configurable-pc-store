import { useReducedMotion } from 'motion/react'
import { useStreamingText } from '../streamingText'

/**
 * Revealed text of one assistant turn: the store keeps the authoritative full
 * text, only the painted prefix is animated while the answer is streaming in.
 * Shared by both chat domains so the reading rhythm is identical.
 */
export function useRevealedText(text: string, running: boolean) {
  const shouldReduceMotion = useReducedMotion() ?? false
  const displayedText = useStreamingText(text, running, shouldReduceMotion)
  const revealInProgress =
    running || (text.length > 0 && displayedText.length < text.length)
  const settled = !running || (text.length > 0 && displayedText.length >= text.length)
  return { displayedText, revealInProgress, settled, shouldReduceMotion }
}
