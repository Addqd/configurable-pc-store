import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Geometry of the two glow fields, asserted on the stylesheet this component ships.
 *
 * jsdom has no layout engine, so the rendered appearance is verified in a real
 * browser; what can be pinned here is the declaration that decides the shape of the
 * light. The current approved shape is a continuous vertical band on each outer
 * viewport edge that fades inward over a short horizontal distance: the field is
 * full-height and the only falloff is horizontal, so no round hotspot can form in
 * the middle of the page. Nothing about the animation is asserted here — the GSAP
 * contract lives in `AmbientBackground.test.tsx`.
 *
 * These assertions are deliberately kept out of `AmbientBackground.test.tsx` so they
 * stay pure text checks — no React render, no DOM.
 */
const ambientCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), 'AmbientBackground.css'),
  'utf8',
)

/** The declarations of one CSS rule, with nested blocks left intact. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(selector)
  if (start === -1) throw new Error(`missing rule ${selector}`)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    else if (css[index] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, index)
    }
  }
  throw new Error(`unbalanced rule ${selector}`)
}

/** One declaration value inside a rule body. */
function declaredValue(body: string, property: string): string {
  const match = [...body.matchAll(/(?:^|[;\s])([\w-]+):\s*([^;]+);/g)]
  .find((item) => item[1] === property)
  if (!match) throw new Error(`missing declaration ${property}`)
  return match[2].trim()
}

/** The width formula that was approved before the reach was doubled. */
const APPROVED_WIDTH = { min: 90, relative: 9.5, max: 280 }

const glowRule = () => ruleBody(ambientCss, '.pc-ambient__glow {')
const leftRule = () => ruleBody(ambientCss, ".pc-ambient__glow[data-side='left']")
const rightRule = () => ruleBody(ambientCss, ".pc-ambient__glow[data-side='right']")

describe('ambient glow geometry', () => {
  it('doubles only the horizontal reach of both existing glow fields', () => {
    const width = declaredValue(glowRule(), 'width')

    expect(width).toBe('clamp(180px, 19vw, 560px)')
    // Every part of the formula is exactly twice the approved value.
    const [min, relative, max] = width
      .match(/clamp\((\d+)px, ([\d.]+)vw, (\d+)px\)/)!
      .slice(1)
      .map(Number)
    expect(min).toBe(APPROVED_WIDTH.min * 2)
    expect(relative).toBeCloseTo(APPROVED_WIDTH.relative * 2, 5)
    expect(max).toBe(APPROVED_WIDTH.max * 2)
    // Exactly one width owner: nothing later in the rule can override the doubling.
    expect(glowRule().match(/(?:^|[;\s])width:/g)).toHaveLength(1)
  })

  it('covers the full viewport height and keeps the viewport-edge anchors unchanged', () => {
    const glow = glowRule()
    // Full-height coverage: the band has no horizontal start or end inside the
    // viewport, so the illumination cannot be clipped into a stripe or an oval.
    expect(declaredValue(glow, 'top')).toBe('0')
    expect(declaredValue(glow, 'height')).toBe('100%')

    // Both fields still start at the outer viewport edges and grow inward only.
    expect(declaredValue(leftRule(), 'left')).toBe('0')
    expect(declaredValue(leftRule(), 'transform-origin')).toBe('left center')
    expect(declaredValue(rightRule(), 'right')).toBe('0')
    expect(declaredValue(rightRule(), 'transform-origin')).toBe('right center')
  })

  it('keeps the peak alpha and the falloff ladder exactly as approved', () => {
    // A wider core must not add brightness: same peak, same alpha multipliers.
    // Asserted straight on the rule text because `.pc-ambient` documents itself with
    // comments between declarations, which `declaredValue()` deliberately does not
    // parse.
    expect(ruleBody(ambientCss, '.pc-ambient {')).toMatch(/^\s*--pc-ambient-peak-alpha:\s*0\.15;/m)

    const ladder = [
      'calc(var(--pc-ambient-peak-alpha) * 0.78)',
      'calc(var(--pc-ambient-peak-alpha) * 0.5)',
      'calc(var(--pc-ambient-peak-alpha) * 0.24)',
      'calc(var(--pc-ambient-peak-alpha) * 0.07)',
    ]
    for (const hue of ['ice', 'violet']) {
      const rule = ruleBody(ambientCss, `.pc-ambient__tint--${hue}`)
      for (const step of ladder) expect(rule.split(step)).toHaveLength(2)
      // Fully transparent at the boundary, so the field has no visible edge.
      expect(rule).toContain('0) 100%')
    }
  })

  it('shapes the light as a horizontally fading band in both colours', () => {
    /** The direction, the gradient type and the stop ladder of one endpoint colour. */
    const geometry = (hue: string) => {
      const rule = ruleBody(ambientCss, `.pc-ambient__tint--${hue}`)
      return {
        gradient: rule.match(/(?:linear|radial)-gradient/)?.[0] ?? 'none',
        direction: rule.match(/gradient\(\s*([^,]+),/)?.[1].trim(),
        stops: [...rule.matchAll(/\)\s+([\d.]+)%/g)].map((item) => item[1]),
      }
    }

    // The falloff is horizontal only: the same alpha at every vertical position, so
    // the band reaches from the top of the window to the bottom without a core.
    expect(geometry('ice')).toEqual({
      gradient: 'linear-gradient',
      direction: 'var(--pc-ambient-fade-angle)',
      stops: ['0', '24', '43', '55', '78', '100'],
    })
    // Ice Blue and Violet must never drift apart.
    expect(geometry('violet')).toEqual(geometry('ice'))

    // No radial or elliptical component is left anywhere: that is exactly the
    // geometry that produced the localised circular hotspot.
    expect(ambientCss).not.toContain('radial-gradient')
    expect(ambientCss).not.toMatch(/ellipse [\d.]+% [\d.]+% at/)

    // Each side fades from its own outer edge inward: 90deg starts at the left
    // edge, 270deg starts at the right edge. Both use the same ladder, so the two
    // sides stay the same colour and the same brightness at every moment.
    expect(declaredValue(leftRule(), '--pc-ambient-fade-angle')).toBe('90deg')
    expect(declaredValue(rightRule(), '--pc-ambient-fade-angle')).toBe('270deg')
  })

  it('keeps the light theme and the suspended state on the same hiding rule', () => {
    const hidden = ruleBody(ambientCss, ".pc-ambient[data-theme='light']")
    expect(declaredValue(hidden, 'visibility')).toBe('hidden')
    expect(ambientCss).toContain("\n.pc-ambient[data-suspended='true']")
  })
})
