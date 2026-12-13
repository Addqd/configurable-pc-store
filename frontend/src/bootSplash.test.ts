import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import indexHtml from '../index.html?raw'
import appSource from './router/RootLayout.tsx?raw'
import { detectBrowserLanguage, initialLanguage } from './i18n'

/**
 * The first-paint placeholder lives in `index.html` and cannot import a module, so
 * its behaviour is asserted on the shipped document itself: the theme bootstrap
 * script, the language bootstrap script, the critical CSS and the two approved logo
 * assets.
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

/**
 * The pre-React language bootstrap: it resolves the interface language, `<html lang>`
 * and the window title before the splash paints. Extracted here so the tests can run
 * it in a sandbox with controlled storage and browser preferences.
 */
const languageScript = indexHtml
  .split('<script>')
  .map((chunk) => chunk.slice(0, chunk.indexOf('</script>')))
  .find((chunk) => chunk.includes('pc-builder-lang')) ?? ''

const RU_TITLE = 'PC Builder — Комплектующие, Сборки и Конфигуратор'
const EN_TITLE = 'PC Builder — Components, Prebuilts & Configurator'

interface SandboxResult { lang: string; title: string; written: Array<[string, string]> }

/** Browser-preference inputs shared by the parity matrix of both implementations. */
interface BrowserCase {
  name: string
  /** `undefined` = no saved preference is set, `null` = the key is absent. */
  stored?: string | null
  languages?: unknown
  language?: unknown
  languagesThrow?: boolean
  languageThrow?: boolean
  navigatorMissing?: boolean
  expected: 'ru' | 'en'
}

type SandboxOptions = Omit<BrowserCase, 'name' | 'expected'>

/** Runs the inline bootstrap with fake `localStorage`, `navigator` and `document`. */
function runLanguageScript(options: SandboxOptions & { storageThrows?: boolean }): SandboxResult {
  const written: Array<[string, string]> = []
  const storage = {
    getItem: (key: string) => {
      if (options.storageThrows) throw new Error('blocked')
      return key === 'pc-builder-lang' ? options.stored ?? null : null
    },
    setItem: (key: string, value: string) => { written.push([key, value]) },
  }
  const documentStub: { documentElement: { lang: string }; title: string } = { documentElement: { lang: '' }, title: '' }
  const navStub = options.navigatorMissing ? undefined : {
    get languages() {
      if (options.languagesThrow) throw new Error('blocked')
      return options.languages
    },
    get language() {
      if (options.languageThrow) throw new Error('blocked')
      return options.language
    },
  }
  new Function('localStorage', 'navigator', 'document', languageScript)(storage, navStub, documentStub)
  return { lang: documentStub.documentElement.lang, title: documentStub.title, written }
}

/** The same inputs through the module implementation of the application. */
function moduleLanguage(options: SandboxOptions): 'ru' | 'en' {
  const stub = options.navigatorMissing ? undefined : ({
    get languages() {
      if (options.languagesThrow) throw new Error('blocked')
      return options.languages
    },
    get language() {
      if (options.languageThrow) throw new Error('blocked')
      return options.language
    },
  } as unknown as Navigator)
  // The module reads the ambient browser, so the case's navigator is installed first.
  vi.stubGlobal('navigator', stub)
  const stored = options.stored
  if (stored !== undefined) {
    if (stored === null) localStorage.removeItem('pc-builder-lang')
    else localStorage.setItem('pc-builder-lang', stored)
  }
  try {
    return stored !== undefined ? initialLanguage() : detectBrowserLanguage()
  } finally {
    vi.unstubAllGlobals()
    localStorage.removeItem('pc-builder-lang')
  }
}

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
    expect(splashMarkup).toContain('<p class="boot-message" lang="ru">Подождите, страница загружается...</p>')
    expect(splashMarkup).toContain('<p class="boot-message" lang="en">Please wait, the page is loading...</p>')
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

  it('is removed by the root-layout effect once React paints', () => {
    // The shell effects moved out of `App.tsx` into the router layout; this is the
    // file that now owns the first-paint removal.
    expect(appSource).toContain("document.getElementById('boot-splash')?.remove()")
    expect(appSource).toMatch(/useLayoutEffect\(\(\) => \{ document\.getElementById\('boot-splash'\)\?\.remove\(\) \}, \[\]\)/)
    // No timer, delay or request tracking is attached to the removal.
    expect(appSource).not.toMatch(/boot-splash[^\n]*(setTimeout|setInterval)/)
  })
})

describe('boot splash language', () => {
  it('carries both approved wordings, each marked with its language', () => {
    expect(splashMarkup).toContain('>Подождите, страница загружается...</p>')
    expect(splashMarkup).toContain('>Please wait, the page is loading...</p>')
    expect(splashMarkup).toMatch(/<p class="boot-message" lang="ru">/)
    expect(splashMarkup).toMatch(/<p class="boot-message" lang="en">/)
  })

  it('paints only the wording that matches the resolved document language', () => {
    // English is hidden until the document language is English, so a Russian frame
    // and an English frame each show exactly one message — no flash of the other.
    expect(css).toMatch(/#boot-splash \.boot-message\[lang="en"\]\s*\{\s*display:\s*none;/)
    expect(css).toMatch(/html\[lang="en"\] #boot-splash \.boot-message\[lang="ru"\]\s*\{\s*display:\s*none;/)
    expect(css).toMatch(/html\[lang="en"\] #boot-splash \.boot-message\[lang="en"\]\s*\{\s*display:\s*block;/)
    // The shared `.boot-message` typography and geometry stay the single source.
    expect(css).toMatch(/#boot-splash \.boot-message\s*\{[^}]*margin:\s*3\.2333vh 0 0;/)
    expect(css).toMatch(/#boot-splash \.boot-message\s*\{[^}]*font-size:\s*min\(2\.1667vh, 1\.22vw\);/)
  })

  it('resolves language, document language and title before React mounts', () => {
    // The bootstrap runs in the head, before the splash markup and the app bundle.
    expect(languageScript.length).toBeGreaterThan(0)
    expect(indexHtml.indexOf('pc-builder-lang')).toBeLessThan(indexHtml.indexOf('<div id="boot-splash"'))
    expect(indexHtml.indexOf('pc-builder-lang')).toBeLessThan(indexHtml.indexOf('/src/main.tsx'))
    expect(languageScript).toContain('documentElement.lang')
    expect(languageScript).toContain('document.title')
    // No timer, request or post-mount patch is involved.
    expect(languageScript).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|fetch\(/)
  })

  it.each([
    ['a saved Russian choice beats an English browser', { stored: 'ru', languages: ['en-US'], language: 'en-US' }, 'ru', RU_TITLE],
    ['a saved English choice beats a Russian browser', { stored: 'en', languages: ['ru-RU'], language: 'ru-RU' }, 'en', EN_TITLE],
    ['a Russian browser without a saved choice', { stored: null, languages: ['ru-RU'], language: 'ru-RU' }, 'ru', RU_TITLE],
    ['a Russian regional variant', { stored: null, languages: ['RU-by'], language: 'RU-by' }, 'ru', RU_TITLE],
    ['an English browser', { stored: null, languages: ['en-GB'], language: 'en-GB' }, 'en', EN_TITLE],
    ['an unsupported browser language', { stored: null, languages: ['ja-JP'], language: 'ja-JP' }, 'en', EN_TITLE],
    ['a browser exposing only navigator.language', { stored: null, languages: undefined, language: 'ru-RU' }, 'ru', RU_TITLE],
    ['an empty browser preference', { stored: null, languages: [''], language: '' }, 'en', EN_TITLE],
    ['an unreadable browser preference', { stored: null, languages: 'ru-RU', language: 42 }, 'en', EN_TITLE],
    ['a browser without any preference', { stored: null, navigatorMissing: true }, 'en', EN_TITLE],
    ['an unsupported saved value', { stored: 'de', languages: ['ru-RU'], language: 'ru-RU' }, 'ru', RU_TITLE],
    ['blocked storage', { storageThrows: true, languages: ['ru-RU'], language: 'ru-RU' }, 'ru', RU_TITLE],
  ])('uses the visitor preference: %s', (_name, options, expectedLang, expectedTitle) => {
    const result = runLanguageScript(options)
    expect(result.lang).toBe(expectedLang)
    expect(result.title).toBe(expectedTitle)
    // Detection never persists itself: only the language switcher writes the key.
    expect(result.written).toEqual([])
  })

  it('keeps one wording for the document title in the splash and in React', () => {
    // `LangUpdater` in `router/RootLayout.tsx` is the post-mount owner of the same
    // two titles.
    expect(languageScript).toContain(EN_TITLE)
    expect(languageScript).toContain(RU_TITLE)
    expect(appSource).toContain(EN_TITLE)
    expect(appSource).toContain(RU_TITLE)
  })

  it('agrees with the language the application itself would start in', () => {
    // `initialLanguage()` is the module-level twin of the inline bootstrap.
    expect(typeof initialLanguage()).toBe('string')
    expect(['ru', 'en']).toContain(initialLanguage())
  })
})

/**
 * One algorithm, two implementations.
 *
 * The pre-React bootstrap in `index.html` and `detectBrowserLanguage()` /
 * `initialLanguage()` must answer identically for the same visitor, otherwise the
 * splash paints one language and React switches to another.
 */
describe('browser language parity (index.html ↔ i18n module)', () => {
  const MATRIX: BrowserCase[] = [
    { name: 'saved RU beats an English browser', stored: 'ru', languages: ['en-US'], language: 'en-US', expected: 'ru' },
    { name: 'saved EN beats a Russian browser', stored: 'en', languages: ['ru-RU'], language: 'ru-RU', expected: 'en' },
    { name: 'an unsupported saved value is ignored', stored: 'de', languages: ['ru-RU'], language: 'ru-RU', expected: 'ru' },
    { name: 'a Russian primary preference', stored: null, languages: ['ru-RU'], language: 'en-US', expected: 'ru' },
    { name: 'a bare Russian code', stored: null, languages: ['RU'], language: 'en', expected: 'ru' },
    { name: 'a Russian underscore variant', stored: null, languages: ['ru_BY'], language: 'en', expected: 'ru' },
    { name: 'surrounding whitespace and mixed case', stored: null, languages: ['  RU-ru\t'], language: 'en', expected: 'ru' },
    { name: 'an English primary preference', stored: null, languages: ['en-GB'], language: 'ru-RU', expected: 'en' },
    { name: 'another valid but unsupported language', stored: null, languages: ['ja-JP'], language: 'ru-RU', expected: 'en' },
    { name: 'an unsupported primary never falls through to a Russian secondary', stored: null, languages: ['de-DE', 'ru-RU'], language: 'ru-RU', expected: 'en' },
    { name: 'an empty first entry falls back to navigator.language', stored: null, languages: ['', 'ru-RU'], language: 'ru-RU', expected: 'ru' },
    { name: 'an empty first entry never promotes a Russian secondary entry', stored: null, languages: ['', 'ru-RU'], language: 'en-US', expected: 'en' },
    { name: 'an empty first entry with no language', stored: null, languages: [''], language: '', expected: 'en' },
    { name: 'non-string entries fall back to navigator.language', stored: null, languages: [null, 42], language: 'ru-RU', expected: 'ru' },
    { name: 'a non-array languages value falls back to navigator.language', stored: null, languages: 'ru-RU', language: 'ru-RU', expected: 'ru' },
    { name: 'no list at all, only navigator.language', stored: null, languages: undefined, language: 'ru-RU', expected: 'ru' },
    { name: 'an unreadable language list', stored: null, languagesThrow: true, languages: ['ru-RU'], language: 'ru-RU', expected: 'ru' },
    { name: 'both browser properties unreadable', stored: null, languagesThrow: true, languageThrow: true, expected: 'en' },
    { name: 'no navigator at all', stored: null, navigatorMissing: true, expected: 'en' },
    { name: 'a saved choice is read before the browser', stored: 'en', languagesThrow: true, languageThrow: true, expected: 'en' },
  ]

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.removeItem('pc-builder-lang')
  })

  it.each(MATRIX)('the pre-React bootstrap resolves $name to $expected', (entry) => {
    const result = runLanguageScript(entry)
    expect(result.lang).toBe(entry.expected)
    // A detected language is never persisted as a manual choice.
    expect(result.written).toEqual([])
  })

  it.each(MATRIX)('the i18n module resolves $name to $expected', (entry) => {
    expect(moduleLanguage(entry)).toBe(entry.expected)
  })

  it.each(MATRIX)('both implementations agree for $name', (entry) => {
    const fromBootstrap = runLanguageScript(entry).lang
    const fromModule = moduleLanguage(entry)
    expect(fromBootstrap).toBe(fromModule)
    expect(fromBootstrap).toBe(entry.expected)
  })
})
