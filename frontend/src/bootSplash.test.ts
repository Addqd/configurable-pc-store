import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import indexHtml from '../index.html?raw'
import appSource from './App.tsx?raw'

/**
 * The first-paint placeholder lives in `index.html` and cannot import a module, so
 * its behaviour is asserted on the shipped document itself: the theme bootstrap
 * script, the critical CSS and the two approved logo assets.
 */
const splashMarkup = (() => {
  const start = indexHtml.indexOf('<div id="boot-splash"')
  const end = indexHtml.indexOf('<div id="root">')
  return indexHtml.slice(start, end)
})()

const css = (() => {
  const start = indexHtml.indexOf('<style>')
  const end = indexHtml.indexOf('</style>')
  return indexHtml.slice(start, end)
})()

const themeScript = (() => {
  const start = indexHtml.indexOf('<script>')
  const end = indexHtml.indexOf('</script>', start)
  return indexHtml.slice(start, end)
})()

const assetPath = (name: string) => resolve(process.cwd(), 'src/assets/logo', name)

const pngHeader = (name: string) => {
  const bytes = readFileSync(assetPath(name))
  return {
    signature: bytes.subarray(0, 8).toString('hex'),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    // 6 = RGBA, i.e. the transparent originals are kept as they are.
    colorType: bytes.readUInt8(25),
  }
}

describe('boot splash document', () => {
  it('keeps the same identifier, live-region role and loading message', () => {
    expect(splashMarkup.startsWith('<div id="boot-splash"')).toBe(true)
    expect(splashMarkup).toContain('role="status"')
    expect(splashMarkup).toContain('aria-live="polite"')
    expect(splashMarkup).toContain('class="boot-message">Подождите, страница загружается...</p>')
  })

  it('sits before the React root so it paints without the application', () => {
    expect(indexHtml.indexOf('id="boot-splash"')).toBeGreaterThan(-1)
    expect(indexHtml.indexOf('id="boot-splash"')).toBeLessThan(indexHtml.indexOf('<div id="root">'))
    expect(indexHtml.indexOf('id="boot-splash"')).toBeLessThan(indexHtml.indexOf('/src/main.tsx'))
  })

  it('replaces the old blue square and horizontal progress bar', () => {
    expect(indexHtml).not.toContain('boot-mark')
    expect(indexHtml).not.toContain('boot-track')
    expect(indexHtml).not.toContain('boot-splash-shimmer')
    expect(indexHtml).not.toMatch(/height:\s*4px/)
    expect(indexHtml).not.toContain('translateX(-100%)')
  })

  it('uses exactly the two approved logo assets, unmodified and theme-selected', () => {
    expect(splashMarkup).toMatch(/src="\/src\/assets\/logo\/pc builder logo\.png"/)
    expect(splashMarkup).toMatch(/src="\/src\/assets\/logo\/pc builder logo dark\.png"/)
    expect(splashMarkup).toMatch(/class="boot-logo-light"[\s\S]*?width="2172"\s+height="724"/)
    expect(splashMarkup).toMatch(/class="boot-logo-dark"[\s\S]*?width="2170"\s+height="725"/)
    // Declared intrinsic sizes + an aspect-ratio box keep the first paint stable.
    expect(css).toMatch(/\.boot-logo\s*\{[^}]*aspect-ratio:\s*2020\s*\/\s*447/)
    // Only one logo is painted; the other one is removed from the layout.
    expect(css).toMatch(/\.boot-logo-dark\s*\{[^}]*display:\s*none/)
    expect(css).toMatch(/html\.dark #boot-splash \.boot-logo-light\s*\{\s*display:\s*none;/)
    expect(css).toMatch(/html\.dark #boot-splash \.boot-logo-dark\s*\{\s*display:\s*block;/)
  })

  it('reads the original PNGs from disk without replacing them', () => {
    expect(pngHeader('pc builder logo.png')).toEqual({
      signature: '89504e470d0a1a0a',
      width: 2172,
      height: 724,
      colorType: 6,
    })
    expect(pngHeader('pc builder logo dark.png')).toEqual({
      signature: '89504e470d0a1a0a',
      width: 2170,
      height: 725,
      colorType: 6,
    })
  })

  it('renders a minimalist circular SVG spinner instead of a progress bar', () => {
    expect(splashMarkup).toMatch(/<svg class="boot-spinner" viewBox="0 0 100 100" aria-hidden="true"/)
    expect(splashMarkup.match(/<circle /g)).toHaveLength(2)
    expect(splashMarkup).toContain('class="boot-spinner-track"')
    expect(splashMarkup).toContain('class="boot-spinner-arc"')
    expect(css).toMatch(/\.boot-spinner-arc\s*\{\s*stroke:\s*#67c9ff;/)
    expect(css).toMatch(/stroke-dasharray:\s*68\.45 211\.6;/)
    expect(css).toMatch(/stroke-linecap:\s*round;/)
    // Lightweight compositor animation, no JavaScript loop.
    expect(css).toMatch(/animation:\s*boot-splash-spin 0\.9s linear infinite;/)
    expect(css).toMatch(/@keyframes boot-splash-spin\s*\{\s*from\s*\{\s*transform:\s*rotate\(269deg\);\s*\}\s*to\s*\{\s*transform:\s*rotate\(629deg\);\s*\}\s*\}/)
    expect(indexHtml).not.toMatch(/requestAnimationFrame|setInterval|setTimeout/)
  })

  it('uses the approved colours per theme', () => {
    expect(css).toMatch(/#boot-splash\s*\{[^}]*background-color:\s*var\(--color-surface-2,\s*#f8fafc\)/)
    expect(css).toMatch(/html\.dark\s*\{[^}]*--color-surface-2:\s*#08090c/)
    expect(css).toMatch(/#boot-splash \.boot-spinner-track\s*\{\s*stroke:\s*#d8ebfa;/)
    expect(css).toMatch(/html\.dark #boot-splash \.boot-spinner-track\s*\{\s*stroke:\s*#354452;/)
    expect(css).toMatch(/#boot-splash \.boot-message\s*\{[^}]*color:\s*#42506b;/)
    expect(css).toMatch(/html\.dark #boot-splash \.boot-message\s*\{\s*color:\s*#cfeaf7;/)
  })

  it('applies the approved typography without loading a new font', () => {
    expect(css).toMatch(/#boot-splash\s*\{[^}]*font-family:\s*"Inter Variable"/)
    expect(css).toMatch(/#boot-splash \.boot-message\s*\{[^}]*font-weight:\s*400;/)
    expect(css).toMatch(/#boot-splash \.boot-message\s*\{[^}]*line-height:\s*1;/)
    // The project loads Inter locally; the splash must not fetch a remote font.
    expect(indexHtml).not.toMatch(/https?:\/\//)
  })

  it('keeps the placeholder decorative for assistive technology', () => {
    expect(splashMarkup.match(/alt=""/g)).toHaveLength(2)
    expect(splashMarkup.match(/aria-hidden="true"/g)).toHaveLength(3)
    expect(splashMarkup).not.toContain('<h1')
  })

  it('respects prefers-reduced-motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*#boot-splash \.boot-spinner\s*\{\s*animation:\s*none;/)
  })

  it('selects the theme before React mounts, from the existing store payload', () => {
    expect(indexHtml.indexOf('pc-builder-theme')).toBeGreaterThan(-1)
    expect(indexHtml).toContain("localStorage.getItem('pc-builder-theme')")
    expect(themeScript).toContain("classList.add('dark')")
    // The bootstrap runs before the splash styles that depend on `.dark`.
    expect(indexHtml.indexOf("classList.add('dark')")).toBeLessThan(indexHtml.indexOf('#boot-splash {'))
    // No second theme system: the splash only reacts to the `.dark` class.
    expect(indexHtml).not.toContain('prefers-color-scheme')
  })

  it('stays independent from the skeleton loading system', () => {
    expect(indexHtml).not.toMatch(/skeleton/i)
    expect(splashMarkup).not.toMatch(/aria-busy|data-loading/)
  })

  it('is removed by the existing App effect once React paints', () => {
    expect(appSource).toContain("document.getElementById('boot-splash')?.remove()")
    expect(appSource).toMatch(/useLayoutEffect\(\(\) => \{ document\.getElementById\('boot-splash'\)\?\.remove\(\) \}, \[\]\)/)
    // No timer, delay or request tracking is attached to the removal.
    expect(appSource).not.toMatch(/boot-splash[^\n]*(setTimeout|setInterval)/)
  })
})
