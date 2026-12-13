import { useReducedMotion } from 'motion/react'

/**
 * The approved overlay animation of the storefront.
 *
 * These are the values of `DemoInfoModal`, the reference implementation: opening is
 * the calmer half — a 220 ms ease-out fade with a short 8 px rise — and closing
 * answers the click quicker with the same movement in 160 ms.
 */
export const DIALOG_ENTER_TRANSITION = { duration: 0.22, ease: 'easeOut' } as const
export const DIALOG_EXIT_TRANSITION = { duration: 0.16, ease: 'easeOut' } as const
/** Reduced motion: no travel and no timed fade, the dialog simply appears. */
export const DIALOG_INSTANT_TRANSITION = { duration: 0 } as const
/** Vertical travel of a centred panel in pixels; dropped when motion is reduced. */
export const DIALOG_PANEL_SHIFT = 8
/** A side drawer starts and ends one full panel width outside its own edge. */
export const DRAWER_OFFSCREEN_X = '-100%'

export interface OverlayMotion {
  /** Transition of the opening half. */
  enter: typeof DIALOG_ENTER_TRANSITION | typeof DIALOG_INSTANT_TRANSITION
  /** Transition of the closing half. */
  exit: typeof DIALOG_EXIT_TRANSITION | typeof DIALOG_INSTANT_TRANSITION
  /** Vertical travel of a centred panel. */
  shift: number
  /** Horizontal travel of a side drawer, measured in panel widths. */
  offscreenX: number | string
}

/**
 * The one Motion configuration of every modal, confirmation dialog, side drawer
 * and large modal popup: the same transitions, the same 8 px displacement, and no
 * travel or timed fade at all when the visitor prefers reduced motion.
 */
export function useOverlayMotion(): OverlayMotion {
  const shouldReduceMotion = useReducedMotion()
  return shouldReduceMotion
    ? {
        enter: DIALOG_INSTANT_TRANSITION,
        exit: DIALOG_INSTANT_TRANSITION,
        shift: 0,
        offscreenX: 0,
      }
    : {
        enter: DIALOG_ENTER_TRANSITION,
        exit: DIALOG_EXIT_TRANSITION,
        shift: DIALOG_PANEL_SHIFT,
        offscreenX: DRAWER_OFFSCREEN_X,
      }
}
