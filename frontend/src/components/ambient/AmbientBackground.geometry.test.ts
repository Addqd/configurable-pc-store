import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Geometry of the two glow fields, asserted on the stylesheet this component ships.
 *
 * jsdom has no layout engine, so the rendered appearance is verified in a real
 * browser; what can be pinned here is the declaration that decides how far the light
 * reaches inward. The approved change was exactly that: double the horizontal reach
 * of the two existing edge glows, and nothing else.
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
  return match[1].trim()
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

  it('keeps the vertical extent and the viewport-edge anchors unchanged', () => {
    const glow = glowRule()
    expect(declaredValue(glow, 'top')).toBe('8vh')
    expect(declaredValue(glow, 'height')).toBe('84vh')

    // Both fields still start at the outer viewport edges and grow inward only.
    expect(declaredValue(leftRule(), 'left')).toBe('0')
    expect(declaredValue(leftRule(), 'transform-origin')).toBe('left center')
    expect(declaredValue(rightRule(), 'right')).toBe('0')
    expect(declaredValue(rightRule(), 'transform-origin')).toBe('right center')
  })

  it('keeps the peak alpha and the falloff ladder exactly as approved', () => {
    // Widening the field must extend the existing falloff, not add light.
    expect(declaredValue(ruleBody(ambientCss, '.pc-ambient {'), '--pc-ambient-peak-alpha')).toBe('0.15')

    const ladder = [
      'calc(var(--pc-ambient-peak-alpha) * 0.78)',
      'calc(var(--pc-ambient-peak-alpha) * 0.5)',
      'calc(var(--pc-ambient-peak-alpha) * 0.24)',
      'calc(var(--pc-ambient-peak-alpha) * 0.07)',
    ]
    const stops = [') 0%,', ') 14%,', ') 32%,', ') 55%,', ') 78%,', ') 100%']
    for (const hue of ['ice', 'violet']) {
      const rule = ruleBody(ambientCss, `.pc-ambient__tint--${hue}`)
      for (const step of ladder) expect(rule.split(step)).toHaveLength(2)
      for (const stop of stops) expect(rule).toContain(stop)
      // Fully transparent at the boundary, so the wider field has no visible edge.
      expect(rule).toContain('0) 100%')
    }
  })

  it('keeps the light theme and the suspended state on the same hiding rule', () => {
    const hidden = ruleBody(ambientCss, ".pc-ambient[data-theme='light']")
    expect(declaredValue(hidden, 'visibility')).toBe('hidden')
    expect(ambientCss).toContain("\n.pc-ambient[data-suspended='true']")
  })
})
