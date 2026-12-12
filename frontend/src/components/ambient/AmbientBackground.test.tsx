import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StrictMode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { gsap } from 'gsap'
import ScrollTrigger from 'gsap/ScrollTrigger'
import { useThemeStore } from '../../stores/themeStore'
import {
  AmbientBackground,
  AMBIENT_BREATH_CYCLE,
  AMBIENT_BREATH_HALF_CYCLE,
  AMBIENT_BREATH_MIN_OPACITY,
  AMBIENT_BREATH_PEAK_OPACITY,
  AMBIENT_BREATH_PEAK_SCALE,
  AMBIENT_COLOR_CYCLE,
  AMBIENT_COLOR_FADE,
  AMBIENT_COLOR_HOLD,
  AMBIENT_SCROLL_DISTANCE,
} from './AmbientBackground'

/**
 * Contract of the site-wide ambient background.
 *
 * The current feature is dark-theme only: one static approved image plus exactly
 * two short glows anchored on the outer left and right viewport edges, breathing
 * together in one 8-second cycle and sharing one 90-second Ice Blue <-> Neon Violet
 * colour cycle. The cancelled light-theme background must not exist at all.
 *
 * JSDOM has no layout engine and no compositor, so these assertions describe the
 * animation structure GSAP actually created (durations, shared targets, ownership,
 * suspension) and the DOM contract of the host. The rendered appearance вЂ” reach,
 * softness, absence of strips/spots вЂ” is verified in a real browser; a unit test is
 * not that evidence.
 */

const GLOW = '.pc-ambient__glow'
const TINT = '.pc-ambient__tint'
const ICE = '.pc-ambient__tint--ice'
const VIOLET = '.pc-ambient__tint--violet'
const SCROLL = '.pc-ambient__scroll'
const BASE = '.pc-ambient__base'

const SIDES = ['left', 'right'] as const

/** All timelines that own the animations of one element (the tween's parents). */
function parentTimelines(element: Element): gsap.core.Timeline[] {
  const parents = gsap
    .getTweensOf(element)
    .map((tween) => tween.parent)
    .filter((parent): parent is gsap.core.Timeline => parent !== null)
  return [...new Set(parents)]
}

function glows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(GLOW)]
}

function tint(glow: HTMLElement, selector: string): HTMLElement {
  const element = glow.querySelector<HTMLElement>(selector)
  if (!element) throw new Error(`missing ${selector}`)
  return element
}

/** `[ice, violet]` opacity of one glow at the current playhead. */
function tintOpacities(glow: HTMLElement): [number, number] {
  return [
    Number(gsap.getProperty(tint(glow, ICE), 'opacity')),
    Number(gsap.getProperty(tint(glow, VIOLET), 'opacity')),
  ]
}

/** Asserts one glow's endpoint opacities, tolerating float noise from GSAP. */
function expectTints(opacities: [number, number], ice: number, violet: number) {
  expect(opacities[0]).toBeCloseTo(ice, 3)
  expect(opacities[1]).toBeCloseTo(violet, 3)
}

/** The single colour timeline that owns both glows' endpoint layers. */
function colorTimeline(container: HTMLElement): gsap.core.Timeline {
  const [timeline] = parentTimelines(tint(glows(container)[0], ICE))
  if (!timeline) throw new Error('the colour layers have no timeline')
  return timeline
}

/** The single breathing timeline that owns both glows. */
function breathingTimeline(container: HTMLElement): gsap.core.Timeline {
  const [timeline] = parentTimelines(glows(container)[0])
  if (!timeline) throw new Error('the glow has no timeline')
  return timeline
}

const scrollTween = (container: HTMLElement) => {
  const scroll = container.querySelector<HTMLElement>(SCROLL)
  if (!scroll) throw new Error('ambient scroll layer is missing')
  const [tween] = gsap.getTweensOf(scroll)
  if (!tween) throw new Error('the scroll layer has no tween')
  return tween
}

const originalMatchMedia = window.matchMedia

function stubMatchMedia(reducedMotion: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reducedMotion && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  // The suite never relies on a preference the host machine happens to have.
  stubMatchMedia(false)
  // The ambient background is dark-theme only, so every test starts there.
  useThemeStore.setState({ isDark: true })
  document.documentElement.classList.add('dark')
})

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
  useThemeStore.setState({ isDark: false })
  document.documentElement.classList.remove('dark')
})

describe('AmbientBackground', () => {
  it('renders exactly one host with exactly two glow regions: left and right', () => {
    const { container } = render(<AmbientBackground />)

    const hosts = container.querySelectorAll('.pc-ambient')
    expect(hosts).toHaveLength(1)
    const host = hosts[0]
    expect(host.getAttribute('aria-hidden')).toBe('true')
    expect(host.getAttribute('data-suspended')).toBe('false')
    expect(host.getAttribute('data-theme')).toBe('dark')

    const regions = glows(container)
    expect(regions).toHaveLength(2)
    expect(regions.map((region) => region.dataset.side)).toEqual([...SIDES])
    // One endpoint layer pair per side вЂ” no third region, no extra light field.
    for (const region of regions) {
      expect(region.querySelectorAll(TINT)).toHaveLength(2)
      expect(tint(region, ICE)).toBeTruthy()
      expect(tint(region, VIOLET)).toBeTruthy()
    }
    // The cancelled light-theme background left no extra image or overlay behind.
    expect(container.querySelectorAll('img')).toHaveLength(1)
    expect(container.querySelectorAll('.pc-ambient__base--light')).toHaveLength(0)
  })

  it('uses only the single approved dark background image', () => {
    const { container } = render(<AmbientBackground />)

    const images = [...container.querySelectorAll<HTMLImageElement>(BASE)]
    expect(images).toHaveLength(1)
    const source = decodeURIComponent(images[0].getAttribute('src') ?? '').toLowerCase()
    expect(source).toContain('background/')
    expect(source).toContain('dark background')
    // Decorative, and it declares its intrinsic size so it cannot reflow the page.
    expect(images[0].getAttribute('alt')).toBe('')
    expect(Number(images[0].getAttribute('width'))).toBe(1672)
    expect(Number(images[0].getAttribute('height'))).toBe(941)
  })

  it('never animates the background image or the dot grid inside it', () => {
    const { container } = render(<AmbientBackground />)

    for (const image of container.querySelectorAll<HTMLImageElement>(BASE)) {
      expect(gsap.getTweensOf(image)).toHaveLength(0)
      expect(image.style.transform).toBe('')
      expect(image.style.opacity).toBe('')
    }
  })

  it('breathes both sides together in one exactly 8-second cycle', () => {
    const { container } = render(<AmbientBackground />)
    const regions = glows(container)

    const breathing = breathingTimeline(container)
    expect(breathing.duration()).toBe(AMBIENT_BREATH_HALF_CYCLE)
    expect(AMBIENT_BREATH_HALF_CYCLE).toBe(4)
    expect(breathing.repeat()).toBe(-1)
    expect(breathing.yoyo()).toBe(true)
    // 4 s forward + 4 s back = the required 8-second full cycle.
    expect(breathing.duration() * 2).toBe(8)
    expect(AMBIENT_BREATH_CYCLE).toBe(8)

    // Both sides are driven by the same timeline instance: one shared phase.
    for (const region of regions) {
      expect(parentTimelines(region)).toEqual([breathing])
      expect(gsap.getTweensOf(region)).toHaveLength(1)
    }

    breathing.pause()
    breathing.progress(0)
    const weak = regions.map((region) => [
      Number(gsap.getProperty(region, 'opacity')),
      Number(gsap.getProperty(region, 'scaleX')),
    ])
    breathing.progress(1)
    const strong = regions.map((region) => [
      Number(gsap.getProperty(region, 'opacity')),
      Number(gsap.getProperty(region, 'scaleX')),
    ])

    // Symmetrical, identical states on both sides, and a clearly visible
    // difference between the weakest and the strongest breath.
    for (const index of [0, 1]) {
      expect(weak[0][index]).toBeCloseTo(weak[1][index], 5)
      expect(strong[0][index]).toBeCloseTo(strong[1][index], 5)
    }
    expect(weak[0][0]).toBeCloseTo(AMBIENT_BREATH_MIN_OPACITY, 3)
    // The strongest breath stops short of full opacity: the peak was reduced by
    // 15-20 % of its former maximum (1) and the dimmest state was left alone.
    expect(strong[0][0]).toBeCloseTo(AMBIENT_BREATH_PEAK_OPACITY, 3)
    expect(AMBIENT_BREATH_PEAK_OPACITY).toBeGreaterThanOrEqual(0.8)
    expect(AMBIENT_BREATH_PEAK_OPACITY).toBeLessThanOrEqual(0.85)
    expect(AMBIENT_BREATH_MIN_OPACITY).toBe(0.5)
    expect(weak[0][1]).toBeCloseTo(1, 3)
    expect(strong[0][1]).toBeCloseTo(AMBIENT_BREATH_PEAK_SCALE, 3)
    expect(strong[0][0] - weak[0][0]).toBeGreaterThan(0.3)
  })

  it('runs one shared 90-second colour cycle with the approved schedule', () => {
    const { container } = render(<AmbientBackground />)
    const [left, right] = glows(container)

    const colour = colorTimeline(container)
    expect(colour.duration()).toBe(AMBIENT_COLOR_CYCLE)
    expect(AMBIENT_COLOR_CYCLE).toBe(90)
    expect(colour.repeat()).toBe(-1)
    expect(colour.yoyo()).toBe(false)
    // The schedule is exactly 30 s hold / 15 s fade / 30 s hold / 15 s fade.
    expect(AMBIENT_COLOR_HOLD).toBe(30)
    expect(AMBIENT_COLOR_FADE).toBe(15)
    expect(AMBIENT_COLOR_HOLD + AMBIENT_COLOR_FADE + AMBIENT_COLOR_HOLD + AMBIENT_COLOR_FADE).toBe(90)

    // Both sides' endpoint layers belong to that one timeline.
    expect(parentTimelines(tint(right, ICE))).toEqual([colour])
    expect(parentTimelines(tint(right, VIOLET))).toEqual([colour])

    colour.pause()
    const at = (seconds: number): [[number, number], [number, number]] => {
      colour.progress(seconds / AMBIENT_COLOR_CYCLE)
      return [tintOpacities(left), tintOpacities(right)]
    }

    // 0-30 s: entirely Ice Blue on both sides.
    for (const seconds of [0, 10, 20, 29]) {
      const [leftState, rightState] = at(seconds)
      expectTints(leftState, 1, 0)
      expectTints(rightState, 1, 0)
    }
    // 30-45 s: both sides crossfade through the same intermediate shade.
    const middle = at(37.5)
    expect(middle[0][0]).toBeCloseTo(0.5, 2)
    expect(middle[0][1]).toBeCloseTo(0.5, 2)
    expect(middle[1][0]).toBeCloseTo(middle[0][0], 5)
    expect(middle[1][1]).toBeCloseTo(middle[0][1], 5)
    // 45-75 s: entirely Neon Violet on both sides.
    for (const seconds of [45, 55, 65, 74]) {
      const [leftState, rightState] = at(seconds)
      expectTints(leftState, 0, 1)
      expectTints(rightState, 0, 1)
    }
    // 75-90 s: both sides crossfade back to the starting hue.
    const back = at(82.5)
    expect(back[0][0]).toBeCloseTo(back[1][0], 5)
    expect(back[0][1]).toBeCloseTo(back[1][1], 5)
    expect(back[0][0] + back[0][1]).toBeCloseTo(1, 5)
    // The loop ends on exactly the state it starts with: seamless repeat.
    const end = at(90)
    const start = at(0)
    expectTints(end[0], start[0][0], start[0][1])
    expectTints(end[1], start[1][0], start[1][1])

    // At every sampled moment both sides are identical and the two layers sum to
    // one complementary pair, so the perceived brightness never doubles.
    for (let seconds = 0; seconds <= AMBIENT_COLOR_CYCLE; seconds += 5) {
      const [leftState, rightState] = at(seconds)
      expect(leftState[0]).toBeCloseTo(rightState[0], 5)
      expect(leftState[1]).toBeCloseTo(rightState[1], 5)
      expect(leftState[0] + leftState[1]).toBeCloseTo(1, 5)
    }
  })

  it('keeps breathing and colour independent of each other', () => {
    const { container } = render(<AmbientBackground />)
    const [left] = glows(container)
    const breathing = breathingTimeline(container)
    const colour = colorTimeline(container)

    expect(colour).not.toBe(breathing)
    // Neither timeline owns a property of the other's element.
    expect(parentTimelines(left)).not.toContain(colour)
    expect(parentTimelines(tint(left, ICE))).not.toContain(breathing)

    // Scrubbing the colour cycle leaves the breath exactly where it wasвЂ¦
    breathing.progress(0.3)
    const breathBefore = [
      Number(gsap.getProperty(left, 'opacity')),
      Number(gsap.getProperty(left, 'scaleX')),
    ]
    colour.progress(0.5)
    expect([
      Number(gsap.getProperty(left, 'opacity')),
      Number(gsap.getProperty(left, 'scaleX')),
    ]).toEqual(breathBefore)

    // вЂ¦and the colour keeps travelling while the breath continues.
    const colourBefore = tintOpacities(left)
    breathing.progress(0.9)
    expect(tintOpacities(left)).toEqual(colourBefore)
  })

  it('scrubs a few pixels of scroll depth instead of playing it', () => {
    const { container } = render(<AmbientBackground />)
    const tween = scrollTween(container)
    const trigger = tween.scrollTrigger

    expect(tween.vars.y).toBe(-AMBIENT_SCROLL_DISTANCE)
    // Subtle by contract: a few pixels, never a horizontal light movement.
    expect(AMBIENT_SCROLL_DISTANCE).toBeGreaterThanOrEqual(6)
    expect(AMBIENT_SCROLL_DISTANCE).toBeLessThanOrEqual(10)
    expect(trigger).toBeTruthy()
    expect(trigger?.vars.start).toBe('top top')
    expect(trigger?.vars.end).toBe('bottom bottom')
    expect(trigger?.vars.scrub).toBe(0.8)
    // No pinning: the document height and the scroll behaviour stay untouched.
    expect(trigger?.vars.pin).toBeUndefined()
    expect(trigger?.animation).toBe(tween)
    // The scroll layer is the only animated one, so the breath never moves.
    expect(gsap.getTweensOf(tint(glows(container)[0], ICE))).not.toContain(tween)
  })

  it('hides and pauses the whole effect on error pages and admin routes', () => {
    const { container, rerender } = render(<AmbientBackground suspended />)
    const [left] = glows(container)
    const breathing = breathingTimeline(container)
    const colour = colorTimeline(container)

    const host = container.querySelector('.pc-ambient')
    expect(host?.getAttribute('data-suspended')).toBe('true')
    expect(breathing.paused()).toBe(true)
    expect(colour.paused()).toBe(true)
    // Nothing was rebuilt while suspended.
    expect(breathingTimeline(container)).toBe(breathing)

    rerender(<AmbientBackground suspended={false} />)

    // The same instances carry on from the phase they were paused at.
    expect(breathingTimeline(container)).toBe(breathing)
    expect(colorTimeline(container)).toBe(colour)
    expect(breathing.paused()).toBe(false)
    expect(colour.paused()).toBe(false)
    expect(container.querySelector('.pc-ambient')?.getAttribute('data-suspended')).toBe('false')
    expect(left).toBe(glows(container)[0])
  })

  it('suspends the dark-only effect in the light theme and resumes it unchanged', () => {
    const { container } = render(<AmbientBackground />)
    const [left] = glows(container)
    const breathing = breathingTimeline(container)
    const colour = colorTimeline(container)
    expect(breathing.paused()).toBe(false)

    // The light theme has no ambient background at all: the host is marked light
    // (and hidden by CSS) and both continuous timelines stop.
    useThemeStore.setState({ isDark: false })
    const host = container.querySelector('.pc-ambient')
    expect(host?.getAttribute('data-theme')).toBe('light')
    expect(breathing.paused()).toBe(true)
    expect(colour.paused()).toBe(true)
    // No light-theme image appears: only the approved dark asset is mounted.
    expect(container.querySelectorAll('img')).toHaveLength(1)

    useThemeStore.setState({ isDark: true })
    expect(container.querySelector('.pc-ambient')?.getAttribute('data-theme')).toBe('dark')
    expect(breathing.paused()).toBe(false)
    expect(colour.paused()).toBe(false)
    expect(breathingTimeline(container)).toBe(breathing)
    expect(colorTimeline(container)).toBe(colour)
    expect(left).toBe(glows(container)[0])
  })

  it('does not duplicate a single timeline when StrictMode replays the effect', () => {
    const triggersBefore = ScrollTrigger.getAll().length
    const { container } = render(
      <StrictMode>
        <AmbientBackground />
      </StrictMode>,
    )

    for (const region of glows(container)) {
      expect(parentTimelines(region)).toHaveLength(1)
      expect(gsap.getTweensOf(region)).toHaveLength(1)
      expect(parentTimelines(tint(region, ICE))).toHaveLength(1)
      expect(parentTimelines(tint(region, VIOLET))).toHaveLength(1)
    }
    // One breathing timeline + one colour timeline + one scroll trigger.
    expect(ScrollTrigger.getAll().length - triggersBefore).toBe(1)
    expect(container.querySelectorAll('.pc-ambient')).toHaveLength(1)
    expect(glows(container)).toHaveLength(2)
  })

  it('reverts every tween and the scroll trigger on unmount', () => {
    const triggersBefore = ScrollTrigger.getAll().length
    const { container, unmount } = render(<AmbientBackground />)
    const regions = glows(container)
    expect(ScrollTrigger.getAll().length - triggersBefore).toBe(1)

    unmount()

    for (const region of regions) {
      expect(gsap.getTweensOf(region)).toHaveLength(0)
      expect(gsap.getTweensOf(tint(region, ICE))).toHaveLength(0)
      expect(gsap.getTweensOf(tint(region, VIOLET))).toHaveLength(0)
    }
    expect(ScrollTrigger.getAll().length).toBe(triggersBefore)
  })

  it('creates no continuous animation at all under prefers-reduced-motion', () => {
    stubMatchMedia(true)
    const triggersBefore = ScrollTrigger.getAll().length
    const { container } = render(<AmbientBackground />)

    expect(ScrollTrigger.getAll().length).toBe(triggersBefore)
    const regions = glows(container)
    for (const region of regions) {
      expect(gsap.getTweensOf(region)).toHaveLength(0)
      expect(gsap.getTweensOf(tint(region, ICE))).toHaveLength(0)
      expect(gsap.getTweensOf(tint(region, VIOLET))).toHaveLength(0)
      // A faint, static glow at the weakest approved intensity remains.
      expect(Number(gsap.getProperty(region, 'opacity'))).toBeCloseTo(AMBIENT_BREATH_MIN_OPACITY, 3)
      expect(Number(gsap.getProperty(region, 'scaleX'))).toBeCloseTo(1, 3)
      expect(Number(gsap.getProperty(tint(region, ICE), 'opacity'))).toBeCloseTo(1, 3)
      expect(Number(gsap.getProperty(tint(region, VIOLET), 'opacity'))).toBeCloseTo(0, 3)
    }
  })
})
