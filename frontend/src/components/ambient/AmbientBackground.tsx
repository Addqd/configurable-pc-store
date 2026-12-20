import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { gsap } from 'gsap'
import ScrollTrigger from 'gsap/ScrollTrigger'
import darkBackgroundImage from '../../assets/background/dark background.png'
import { useThemeStore } from '../../stores/themeStore'
import './AmbientBackground.css'

/**
 * Registers ScrollTrigger the first time the effect needs it.
 *
 * The plugin enables itself through media queries, so an environment without
 * `matchMedia` (jsdom in the unit tests) cannot load it: registering at module
 * scope throws during module evaluation and takes the whole import graph — every
 * page, the router, `App` — down with it. Registering lazily, after mount, keeps
 * every renderer importable and skips only the secondary scroll depth where the
 * plugin genuinely cannot work. Registration is idempotent, so running it on each
 * mount is harmless.
 */
function enableScrollTrigger(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    gsap.registerPlugin(ScrollTrigger)
    return true
  } catch {
    return false
  }
}

/** Forward half of one breath: minimum -> maximum. `yoyo` mirrors it. */
export const AMBIENT_BREATH_HALF_CYCLE = 4
/** One complete breath: minimum -> maximum -> minimum. */
export const AMBIENT_BREATH_CYCLE = AMBIENT_BREATH_HALF_CYCLE * 2
/** Ice Blue hold -> crossfade -> Neon Violet hold -> crossfade back. */
export const AMBIENT_COLOR_CYCLE = 90
/** Each endpoint hue is held for this long before the shared crossfade starts. */
export const AMBIENT_COLOR_HOLD = 30
/** Duration of each of the two simultaneous Ice Blue <-> Neon Violet crossfades. */
export const AMBIENT_COLOR_FADE = 15
/** Secondary scroll displacement: a few pixels of depth, never a light movement. */
export const AMBIENT_SCROLL_DISTANCE = 8
/** Weakest breathing state: never fully absent, never a flash. */
export const AMBIENT_BREATH_MIN_OPACITY = 0.5
/**
 * Strongest breathing state. The only intensity parameter of the light that is
 * reduced here: 0.83 is 17 % below the previous full peak of 1, so the glow stops
 * short of its former maximum while the dimmest state (`0.5`) is untouched.
 * The gradient peak alpha (`--pc-ambient-peak-alpha`) is deliberately *not* the
 * knob: it scales the weakest breath too, and the approved peak alpha stays 0.15.
 */
export const AMBIENT_BREATH_PEAK_OPACITY = 0.83
/** Inward reach at the strongest breath, anchored on the outer viewport edge. */
export const AMBIENT_BREATH_PEAK_SCALE = 1.1

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

type AmbientSide = 'left' | 'right'

/** The only two light fields: one per outer viewport edge. */
const SIDES: readonly AmbientSide[] = ['left', 'right']

/** jsdom has no `matchMedia`; every other environment answers the query. */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(REDUCED_MOTION_QUERY)
    // A preference changed while the page is open must take effect immediately.
    const onChange = () => setReduced(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return reduced
}

interface AmbientBackgroundProps {
  /**
   * Hides and pauses the whole effect.
   *
   * Fullscreen error pages and the admin area own the screen with an opaque
   * surface of their own, so the light must neither be visible nor keep working.
   * The timelines are paused — never recreated — so returning to an ordinary
   * storefront route resumes the exact same breathing and colour phase.
   */
  suspended?: boolean
}

/**
 * The single animated ambient background of the dark storefront.
 *
 * Mounted once in the shared root layout, so it survives ordinary navigation and
 * there is never more than one instance. Everything is created inside a
 * `gsap.context()` scoped to the host, so one `revert()` in the effect cleanup
 * removes every tween, timeline and ScrollTrigger it created — which is what
 * makes the React StrictMode `setup -> cleanup -> setup` sequence safe.
 *
 * The composition is two short, fog-like glows anchored on the outer left and
 * right viewport edges. Both are driven by the *same* tween objects, so they
 * breathe in one phase and always carry the same colour: "one shared hue" is a
 * structural property of the markup, not a value that has to be kept in sync.
 *
 * The light theme has no ambient background at all — that feature was cancelled.
 * The host stays mounted for route continuity but is hidden, and both continuous
 * timelines are paused, so nothing invisible keeps being animated.
 *
 * Animated properties are limited to `opacity` and `transform`. The approved base
 * image is static and is never animated. Under `prefers-reduced-motion` no
 * timeline and no ScrollTrigger is created at all: the visitor gets the weakest
 * approved glow, standing still.
 */
export function AmbientBackground({ suspended = false }: AmbientBackgroundProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  /**
   * The continuous timelines only (breathing + colour).
   *
   * The scroll depth tween is deliberately **not** here: ScrollTrigger owns its
   * paused state, and calling `resume()` on a scrubbed tween would make it play to
   * the end on its own instead of following the scrollbar.
   */
  const timelinesRef = useRef<gsap.core.Timeline[]>([])
  const reducedMotion = usePrefersReducedMotion()
  // The theme store is the single source of truth for the theme, so the hidden
  // state (CSS, through `data-theme`) and the paused state (GSAP) can never
  // disagree.
  const isDark = useThemeStore((state) => state.isDark)
  const active = isDark && !suspended

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const context = gsap.context(() => {
      const glows = gsap.utils.toArray<HTMLElement>('.pc-ambient__glow', host)
      const iceLayers = gsap.utils.toArray<HTMLElement>('.pc-ambient__tint--ice', host)
      const violetLayers = gsap.utils.toArray<HTMLElement>('.pc-ambient__tint--violet', host)
      const scrollTriggersAvailable = enableScrollTrigger()

      if (reducedMotion) {
        // Static, weakest approved glow: no timeline to pause, nothing to scrub.
        gsap.set(glows, { opacity: AMBIENT_BREATH_MIN_OPACITY, scaleX: 1 })
        gsap.set(iceLayers, { opacity: 1 })
        gsap.set(violetLayers, { opacity: 0 })
        timelinesRef.current = []
        return
      }

      /**
       * Colour cycle — one timeline for both sides, independent of breathing.
       *
       * 0-30 s ice only, 30-45 s crossfade to violet, 45-75 s violet only,
       * 75-90 s crossfade back. Both sides are the target of the *same* tweens, so
       * they always pass through the same intermediate shade at the same moment.
       * The cycle ends on exactly the state it starts with, which makes
       * `repeat: -1` seamless.
       */
      const colorCycle = gsap.timeline({ repeat: -1 })
      colorCycle
        .set(iceLayers, { opacity: 1 }, 0)
        .set(violetLayers, { opacity: 0 }, 0)
        .to(iceLayers, { opacity: 0, duration: AMBIENT_COLOR_FADE, ease: 'sine.inOut' }, AMBIENT_COLOR_HOLD)
        .to(
          violetLayers,
          { opacity: 1, duration: AMBIENT_COLOR_FADE, ease: 'sine.inOut' },
          AMBIENT_COLOR_HOLD,
        )
        .to(
          iceLayers,
          { opacity: 1, duration: AMBIENT_COLOR_FADE, ease: 'sine.inOut' },
          AMBIENT_COLOR_HOLD + AMBIENT_COLOR_FADE + AMBIENT_COLOR_HOLD,
        )
        .to(
          violetLayers,
          { opacity: 0, duration: AMBIENT_COLOR_FADE, ease: 'sine.inOut' },
          AMBIENT_COLOR_HOLD + AMBIENT_COLOR_FADE + AMBIENT_COLOR_HOLD,
        )

      /**
       * Breathing — one timeline, both glows, one phase.
       *
       * `duration: 4` with `yoyo: true` is a 8-second minimum -> maximum ->
       * minimum cycle that continues immediately. Only `opacity` and `scaleX`
       * change: with `transform-origin` on the outer edge (CSS), the stronger
       * state reaches inward instead of spreading in both directions, and nothing
       * travels across the page.
       */
      const breathing = gsap.timeline({ repeat: -1, yoyo: true, paused: true })
      breathing.fromTo(
        glows,
        { opacity: AMBIENT_BREATH_MIN_OPACITY, scaleX: 1 },
        {
          opacity: AMBIENT_BREATH_PEAK_OPACITY,
          scaleX: AMBIENT_BREATH_PEAK_SCALE,
          duration: AMBIENT_BREATH_HALF_CYCLE,
          ease: 'sine.inOut',
        },
      )

      /**
       * Secondary scroll depth.
       *
       * A separate element from the breathing glows, so the scrubbed `y` and the
       * breathing transform never compete. No pinning, no snap, no scroll proxy and
       * no document-height change: the page keeps scrolling exactly as before, and
       * a page shorter than the viewport simply keeps this at zero.
       */
      gsap.fromTo('.pc-ambient__scroll', { y: 0 }, {
        y: -AMBIENT_SCROLL_DISTANCE,
        ease: 'none',
        // Without a usable ScrollTrigger the static glow simply keeps its baseline
        // position; breathing and colour are unaffected.
        scrollTrigger: scrollTriggersAvailable ? {
          // The whole document is the scroll range: 'top top' -> 'bottom bottom' is
          // exactly 0 % -> 100 % of the page, and it survives a document that grows
          // when a route's data arrives (the range is re-measured on refresh).
          trigger: document.documentElement,
          start: 'top top',
          end: 'bottom bottom',
          scrub: 0.8,
          invalidateOnRefresh: true,
        } : undefined,
      })

      // The scrubbed scroll tween and its ScrollTrigger are owned by this context
      // and are reverted with it.
      timelinesRef.current = [colorCycle, breathing]
    }, host)

    return () => {
      timelinesRef.current = []
      // Reverts every tween, timeline and ScrollTrigger created above and restores
      // the elements to their pre-animation state.
      context.revert()
    }
  }, [reducedMotion])

  // Only the two continuous timelines are started or suspended here; nothing is
  // rebuilt, so leaving a light page, an error page or `/admin` resumes the exact
  // phase the effect was in. The scrubbed scroll tween is intentionally left
  // alone: it does no continuous work while the page is not scrolling, and the
  // host is hidden meanwhile.
  useEffect(() => {
    for (const timeline of timelinesRef.current) {
      if (active) timeline.resume()
      else timeline.pause()
    }
  }, [active, reducedMotion])

  // The scroll range depends on the document height, which changes when a route
  // renders and when that route's data arrives. Re-measuring on height changes
  // keeps the scroll tween correct without touching either timeline; a range that
  // was measured too early would otherwise stay wrong for the whole page.
  useEffect(() => {
    if (reducedMotion || !enableScrollTrigger()) return
    let frame = 0
    const refresh = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => ScrollTrigger.refresh())
    }
    refresh()
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frame)
    const observer = new ResizeObserver(refresh)
    observer.observe(document.documentElement)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [reducedMotion])

  // Single source of truth for the displacement: the CSS extension of the
  // animated scroll layer reads the same value the tween moves it by.
  const hostStyle = {
    '--pc-ambient-scroll-distance': `${AMBIENT_SCROLL_DISTANCE}px`,
  } as CSSProperties

  return (
    <div
      ref={hostRef}
      className="pc-ambient"
      style={hostStyle}
      data-theme={isDark ? 'dark' : 'light'}
      data-suspended={suspended ? 'true' : 'false'}
      aria-hidden="true"
    >
      {/*
        The single approved background image. It is never transformed, scaled,
        faded or recoloured, so its dot grid stays exactly where the file puts it.
      */}
      <img
        className="pc-ambient__base"
        src={darkBackgroundImage}
        alt=""
        width={1672}
        height={941}
        decoding="async"
        draggable={false}
      />
      {/* Scroll displacement only — never a property of the glows themselves. */}
      <div className="pc-ambient__scroll">
        {SIDES.map((side) => (
          <div key={side} className="pc-ambient__glow" data-side={side}>
            <div className="pc-ambient__tint pc-ambient__tint--ice" />
            <div className="pc-ambient__tint pc-ambient__tint--violet" />
          </div>
        ))}
      </div>
    </div>
  )
}
