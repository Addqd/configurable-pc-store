import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StrictMode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { gsap } from 'gsap'
import ScrollTrigger from 'gsap/ScrollTrigger'
import {
  AmbientBackground,
  AMBIENT_BREATH_HALF_CYCLE,
  AMBIENT_BREATH_MIN_OPACITY,
  AMBIENT_BREATH_TRAVEL,
  AMBIENT_COLOR_CYCLE,
  AMBIENT_SCROLL_DISTANCE,
} from './AmbientBackground'

/**
 * Contract of the site-wide ambient background: one host, the two approved theme
 * images as static base layers, four breathing regions with staggered phases, an
 * independent 90-second colour loop, a scrubbed scroll depth, StrictMode-safe
 * cleanup and a reduced-motion fallback.
 *
 * JSDOM has no layout engine and no compositor, so these assertions describe the
 * animation structure GSAP actually created (durations, phases, ownership) and the
 * class/DOM contract of the theme images. The rendered appearance is verified in a
 * real browser; a unit test is not that evidence.
 */

const REGIONS = ['ul', 'ur', 'll', 'lr'] as const

const HOST = '.pc-ambient'
const REGION = '.pc-ambient__region'
const SCROLL = '.pc-ambient__scroll'
const ICE = '.pc-ambient__layer--ice'
const VIOLET = '.pc-ambient__layer--violet'

/** All timelines that own the animations of one element (the tween's parents). */
function parentTimelines(element: Element): gsap.core.Timeline[] {
  const parents = gsap
    .getTweensOf(element)
    .map((tween) => tween.parent)
    .filter((parent): parent is gsap.core.Timeline => parent !== null)
  return [...new Set(parents)]
}

const scrollTween = (container: HTMLElement) => {
  const scroll = container.querySelector<HTMLElement>(SCROLL)
  if (!scroll) throw new Error('ambient scroll layer is missing')
  const [tween] = gsap.getTweensOf(scroll)
  if (!tween) throw new Error('the scroll layer has no tween')
  return tween
}

const regionElements = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>(REGION)]

const originalMatchMedia = window.matchMedia

beforeEach(() => {
  // The suite never relies on a preference the host machine happens to have.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
  document.documentElement.classList.remove('dark')
})

describe('AmbientBackground', () => {
  it('renders exactly one host with four regions and two endpoint layers each', () => {
    const { container } = render(<AmbientBackground />)

    const hosts = container.querySelectorAll(HOST)
    expect(hosts).toHaveLength(1)
    const host = hosts[0]
    expect(host.getAttribute('aria-hidden')).toBe('true')
    expect(host.getAttribute('data-suspended')).toBe('false')

    const regions = regionElements(container)
    expect(regions.map((region) => region.dataset.region)).toEqual([...REGIONS])
    for (const region of regions) {
      expect(region.querySelectorAll(`.pc-ambient__layer`)).toHaveLength(2)
      expect(region.querySelector(ICE)).toBeTruthy()
      expect(region.querySelector(VIOLET)).toBeTruthy()
    }
  })

  it('uses exactly the two approved background images, one per theme', () => {
    const { container } = render(<AmbientBackground />)

    const images = [...container.querySelectorAll<HTMLImageElement>('.pc-ambient__base')]
    expect(images).toHaveLength(2)

    const dark = images.find((image) => image.className.includes('pc-ambient__base--dark'))
    const light = images.find((image) => image.className.includes('pc-ambient__base--light'))
    expect(dark).toBeTruthy()
    expect(light).toBeTruthy()

    // Both images come from the approved background folder, and each one is the
    // correct theme asset — not a promotional image or a reference screenshot.
    const source = (image?: HTMLImageElement) =>
      decodeURIComponent(image?.getAttribute('src') ?? '').toLowerCase()
    expect(source(dark)).toContain('background/')
    expect(source(dark)).toContain('dark')
    expect(source(light)).toContain('background/')
    expect(source(light)).toContain('white')

    // Both images declare their intrinsic size and stay decorative.
    for (const image of images) {
      expect(image.getAttribute('alt')).toBe('')
      expect(Number(image.getAttribute('width'))).toBeGreaterThan(0)
      expect(Number(image.getAttribute('height'))).toBeGreaterThan(0)
    }
  })

  it('keeps both base images completely static while the glow animates', () => {
    const { container } = render(<AmbientBackground />)

    for (const image of container.querySelectorAll<HTMLImageElement>('.pc-ambient__base')) {
      expect(gsap.getTweensOf(image)).toHaveLength(0)
      expect(image.style.transform).toBe('')
      expect(image.style.opacity).toBe('')
    }
  })

  it('runs one 30-second yoyo breathing cycle per region with staggered phases', () => {
    const { container } = render(<AmbientBackground />)
    const regions = regionElements(container)

    const progress: number[] = []
    for (const region of regions) {
      const timelines = parentTimelines(region)
      expect(timelines).toHaveLength(1)
      const breathing = timelines[0]
      expect(breathing.duration()).toBe(AMBIENT_BREATH_HALF_CYCLE)
      expect(breathing.repeat()).toBe(-1)
      expect(breathing.yoyo()).toBe(true)
      // 15 s forward + 15 s back = the approved 30-second full cycle.
      expect(breathing.duration() * 2).toBe(30)
      progress.push(breathing.progress())
    }

    // 0 s, 4.5 s, 9 s and 13.5 s of a 15 s half-cycle: strictly increasing.
    expect([...progress].sort((a, b) => a - b)).toEqual(progress)
    expect(new Set(progress).size).toBe(regions.length)
  })

  it('crossfades the two endpoint colours over an independent 90-second loop', () => {
    const { container } = render(<AmbientBackground />)
    const ice = container.querySelector<HTMLElement>(ICE)
    const violet = container.querySelector<HTMLElement>(VIOLET)
    if (!ice || !violet) throw new Error('colour layers are missing')

    const [colour] = parentTimelines(ice)
    expect(colour).toBeTruthy()
    expect(colour.duration()).toBe(AMBIENT_COLOR_CYCLE)
    expect(colour.repeat()).toBe(-1)
    expect(colour.yoyo()).toBe(false)
    // The same timeline owns the violet endpoints of every region.
    expect(parentTimelines(violet)).toContain(colour)

    colour.pause()
    const at = (seconds: number) => {
      colour.progress(seconds / AMBIENT_COLOR_CYCLE)
      return [Number(gsap.getProperty(ice, 'opacity')), Number(gsap.getProperty(violet, 'opacity'))]
    }

    // 0-30 s: ice dominant.
    expect(at(0)).toEqual([1, 0])
    expect(at(29)).toEqual([1, 0])
    // 30-45 s: smooth ice -> violet, mixing through the middle.
    const halfWay = at(37.5)
    expect(halfWay[0]).toBeCloseTo(0.5, 2)
    expect(halfWay[1]).toBeCloseTo(0.5, 2)
    // 45-75 s: violet dominant.
    expect(at(45)).toEqual([0, 1])
    expect(at(74)).toEqual([0, 1])
    // 75-90 s: back to ice, ending exactly where the loop starts.
    expect(at(82.5)[0] + at(82.5)[1]).toBeCloseTo(1, 5)
    expect(at(90)).toEqual([1, 0])

    // At every sampled moment the two layers remain a complementary pair, so the
    // overall brightness never doubles while the hue travels.
    for (let seconds = 0; seconds <= AMBIENT_COLOR_CYCLE; seconds += 5) {
      const [iceOpacity, violetOpacity] = at(seconds)
      expect(iceOpacity + violetOpacity).toBeCloseTo(1, 5)
    }
    colour.play()
  })

  it('scrubs a small scroll displacement instead of playing it', () => {
    const { container } = render(<AmbientBackground />)
    const tween = scrollTween(container)
    const trigger = tween.scrollTrigger

    expect(tween.vars.y).toBe(-AMBIENT_SCROLL_DISTANCE)
    expect(AMBIENT_SCROLL_DISTANCE).toBeGreaterThanOrEqual(12)
    expect(AMBIENT_SCROLL_DISTANCE).toBeLessThanOrEqual(16)
    expect(trigger).toBeTruthy()
    expect(trigger?.vars.start).toBe('top top')
    expect(trigger?.vars.end).toBe('bottom bottom')
    expect(trigger?.vars.scrub).toBe(0.8)
    // No pinning: the document height and the scroll behaviour stay untouched.
    expect(trigger?.vars.pin).toBeUndefined()
    expect(trigger?.animation).toBe(tween)
  })

  it('does not duplicate a single timeline when StrictMode replays the effect', () => {
    const triggersBefore = ScrollTrigger.getAll().length
    const { container } = render(
      <StrictMode>
        <AmbientBackground />
      </StrictMode>,
    )

    for (const region of regionElements(container)) {
      expect(parentTimelines(region)).toHaveLength(1)
      expect(gsap.getTweensOf(region)).toHaveLength(1)
    }
    // Four breathing timelines + one colour timeline, and one scroll trigger.
    expect(ScrollTrigger.getAll().length - triggersBefore).toBe(1)
    expect(container.querySelectorAll(HOST)).toHaveLength(1)
  })

  it('reverts every tween and the scroll trigger on unmount', () => {
    const triggersBefore = ScrollTrigger.getAll().length
    const { container, unmount } = render(<AmbientBackground />)
    const regions = regionElements(container)
    expect(ScrollTrigger.getAll().length - triggersBefore).toBe(1)

    unmount()

    for (const region of regions) expect(gsap.getTweensOf(region)).toHaveLength(0)
    expect(ScrollTrigger.getAll().length).toBe(triggersBefore)
  })

  it('suspends by pausing the existing timelines and resumes the same instances', () => {
    const { container, rerender } = render(<AmbientBackground suspended />)
    const region = regionElements(container)[0]
    const [breathing] = parentTimelines(region)
    expect(breathing.paused()).toBe(true)

    rerender(<AmbientBackground suspended={false} />)

    // Same instance: suspension must never rebuild the animation.
    expect(parentTimelines(region)).toEqual([breathing])
    expect(breathing.paused()).toBe(false)
    rerender(<AmbientBackground suspended />)
    expect(parentTimelines(region)).toEqual([breathing])
    expect(breathing.paused()).toBe(true)
  })

  it('keeps the running phase when the theme class changes', () => {
    const { container, rerender } = render(<AmbientBackground />)
    const region = regionElements(container)[0]
    const [breathing] = parentTimelines(region)
    const before = breathing.progress()

    // A theme change is a class on <html>; the animated nodes stay mounted.
    document.documentElement.classList.add('dark')
    rerender(<AmbientBackground />)

    expect(container.querySelectorAll(HOST)).toHaveLength(1)
    expect(parentTimelines(region)).toEqual([breathing])
    expect(breathing.progress()).toBeGreaterThanOrEqual(before)
    // The theme assets are chosen by that class, not by re-creating the host.
    expect(container.querySelector('.pc-ambient__base--dark')).toBeTruthy()
    expect(container.querySelector('.pc-ambient__base--light')).toBeTruthy()
  })

  it('creates no continuous animation at all under prefers-reduced-motion', () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia

    const triggersBefore = ScrollTrigger.getAll().length
    const { container } = render(<AmbientBackground />)

    expect(ScrollTrigger.getAll().length).toBe(triggersBefore)
    const ice = container.querySelector<HTMLElement>(ICE)
    const violet = container.querySelector<HTMLElement>(VIOLET)
    if (!ice || !violet) throw new Error('colour layers are missing')
    expect(gsap.getTweensOf(ice)).toHaveLength(0)
    expect(gsap.getTweensOf(violet)).toHaveLength(0)

    // A static glow at the weakest approved intensity remains.
    for (const region of regionElements(container)) {
      expect(gsap.getTweensOf(region)).toHaveLength(0)
      expect(Number(gsap.getProperty(region, 'opacity'))).toBeCloseTo(AMBIENT_BREATH_MIN_OPACITY, 3)
      expect(Number(gsap.getProperty(region, 'scaleY'))).toBeCloseTo(1, 3)
    }
    expect(Number(gsap.getProperty(violet, 'opacity'))).toBe(0)
    expect(Number(gsap.getProperty(ice, 'opacity'))).toBe(1)
    expect(AMBIENT_BREATH_TRAVEL).toBe(8)
  })
})
