import { useEffect, useRef, useState } from 'react'
import { gsap } from 'gsap'
import ScrollTrigger from 'gsap/ScrollTrigger'
import darkBackgroundImage from '../../assets/background/dark background.png'
import lightBackgroundImage from '../../assets/background/white backgrond.jfif'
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

/** One forward pass of the breathing envelope; `yoyo` makes the full cycle twice as long. */
export const AMBIENT_BREATH_HALF_CYCLE = 15
/** Ice Blue -> Neon Violet -> Ice Blue, independent of the breathing cycle. */
export const AMBIENT_COLOR_CYCLE = 90
/** Secondary scroll displacement, deliberately smaller than one breathing step. */
export const AMBIENT_SCROLL_DISTANCE = 14
/** Weakest breathing state: never fully absent, never a flash. */
export const AMBIENT_BREATH_MIN_OPACITY = 0.62
/** Vertical breathing travel in px, around the baseline centre of each region. */
export const AMBIENT_BREATH_TRAVEL = 8

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

type AmbientRegion = 'ul' | 'ur' | 'll' | 'lr'

const REGIONS: readonly AmbientRegion[] = ['ul', 'ur', 'll', 'lr']

/**
 * Phase of the breathing cycle per region (seconds).
 *
 * The four fields must never pulse in lockstep, otherwise the composition reads
 * as one mechanical lamp instead of drifting fog.
 */
const PHASE_SECONDS: Record<AmbientRegion, number> = { ul: 0, ur: 4.5, ll: 9, lr: 13.5 }

/** Peak vertical scale per region: slightly different, so no two fields are identical. */
const PEAK_SCALE: Record<AmbientRegion, number> = { ul: 1.12, ur: 1.1, ll: 1.14, lr: 1.13 }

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
 * The single animated ambient background of the storefront.
 *
 * Mounted once in the shared root layout, so it survives ordinary navigation and
 * there is never more than one instance. Everything is created inside a
 * `gsap.context()` scoped to the host, so one `revert()` in the effect cleanup
 * removes every tween, timeline and ScrollTrigger it created — which is what
 * makes the React StrictMode `setup -> cleanup -> setup` sequence safe.
 *
 * Animated properties are limited to `opacity` and `transform`. The approved base
 * images are static and are never animated. Under `prefers-reduced-motion` no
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

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const context = gsap.context(() => {
      const regions = gsap.utils.toArray<HTMLElement>('.pc-ambient__region', host)
      const iceLayers = gsap.utils.toArray<HTMLElement>('.pc-ambient__layer--ice', host)
      const violetLayers = gsap.utils.toArray<HTMLElement>('.pc-ambient__layer--violet', host)
      const scrollTriggersAvailable = enableScrollTrigger()

      if (reducedMotion) {
        // Static, weakest approved glow: no timeline to pause, nothing to scrub.
        gsap.set(regions, { opacity: AMBIENT_BREATH_MIN_OPACITY, y: AMBIENT_BREATH_TRAVEL, scale: 1 })
        gsap.set(iceLayers, { opacity: 1 })
        gsap.set(violetLayers, { opacity: 0 })
        timelinesRef.current = []
        return
      }

      /**
       * Colour cycle — independent of breathing.
       *
       * One timeline for all eight layers: 0-30 s ice only, 30-45 s crossfade to
       * violet, 45-75 s violet only, 75-90 s crossfade back. It ends on exactly the
       * state it starts with, so `repeat: -1` is seamless. The two endpoint hues
       * are the only colours involved; intermediate shades are their mixtures.
       */
      const colorCycle = gsap.timeline({ repeat: -1 })
      colorCycle
        .set(iceLayers, { opacity: 1 }, 0)
        .set(violetLayers, { opacity: 0 }, 0)
        .to(iceLayers, { opacity: 0, duration: 15, ease: 'sine.inOut' }, 30)
        .to(violetLayers, { opacity: 1, duration: 15, ease: 'sine.inOut' }, 30)
        .to(iceLayers, { opacity: 1, duration: 15, ease: 'sine.inOut' }, 75)
        .to(violetLayers, { opacity: 0, duration: 15, ease: 'sine.inOut' }, 75)

      /**
       * Breathing — one timeline per region, all four running simultaneously.
       *
       * `duration: 15` with `yoyo: true` is a 30-second minimum -> maximum ->
       * minimum cycle that continues immediately into the next one. `progress()`
       * applies the per-region phase offset before the first frame, so the four
       * fields are already out of step when the visitor arrives.
       */
      const breathing = regions.map((region) => {
        const name = region.dataset.region as AmbientRegion
        const phase = PHASE_SECONDS[name] ?? 0
        const timeline = gsap.timeline({ repeat: -1, yoyo: true, paused: true })
        timeline.fromTo(
          region,
          { opacity: AMBIENT_BREATH_MIN_OPACITY, y: AMBIENT_BREATH_TRAVEL, scale: 1 },
          {
            opacity: 1,
            y: -AMBIENT_BREATH_TRAVEL,
            scale: PEAK_SCALE[name] ?? 1.12,
            duration: AMBIENT_BREATH_HALF_CYCLE,
            ease: 'sine.inOut',
          },
        )
        timeline.progress(phase / AMBIENT_BREATH_HALF_CYCLE).play()
        return timeline
      })

      /**
       * Secondary scroll depth.
       *
       * A separate element from the breathing regions, so the scrubbed `y` and the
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

      timelinesRef.current = [colorCycle, ...breathing]
      // The scrubbed scroll tween and its ScrollTrigger are owned by this context
      // and are reverted with it.
    }, host)

    return () => {
      timelinesRef.current = []
      // Reverts every tween, timeline and ScrollTrigger created above and restores
      // the elements to their pre-animation state.
      context.revert()
    }
  }, [reducedMotion])

  // Suspension only pauses what already exists; nothing is rebuilt or restarted.
  // The scrubbed scroll tween is intentionally left alone: it does no continuous
  // work while the page is not scrolling, and the host is hidden meanwhile.
  useEffect(() => {
    for (const timeline of timelinesRef.current) {
      if (suspended) timeline.pause()
      else timeline.resume()
    }
  }, [suspended, reducedMotion])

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

  return (
    <div
      ref={hostRef}
      className="pc-ambient"
      data-suspended={suspended ? 'true' : 'false'}
      aria-hidden="true"
    >
      {/*
        The two approved background images, identical in sizing and position.
        Only the inactive theme image is hidden; neither is ever transformed,
        scaled or faded, so the dot grid stays exactly where the file puts it.
      */}
      <img
        className="pc-ambient__base pc-ambient__base--light"
        src={lightBackgroundImage}
        alt=""
        width={2121}
        height={1414}
        decoding="async"
        draggable={false}
      />
      <img
        className="pc-ambient__base pc-ambient__base--dark"
        src={darkBackgroundImage}
        alt=""
        width={1672}
        height={941}
        decoding="async"
        draggable={false}
      />
      <div className="pc-ambient__scroll">
        {REGIONS.map((region) => (
          <div key={region} className="pc-ambient__region" data-region={region}>
            <div className="pc-ambient__layer pc-ambient__layer--ice" />
            <div className="pc-ambient__layer pc-ambient__layer--violet" />
          </div>
        ))}
      </div>
    </div>
  )
}
