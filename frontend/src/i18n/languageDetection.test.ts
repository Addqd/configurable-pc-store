import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectBrowserLanguage, initialLanguage, savedLanguage } from './index'

/**
 * Default-language rules.
 *
 * A saved manual choice always wins; otherwise the browser's primary preferred
 * language decides (`ru` / `ru-*` → Russian), every other or unavailable preference
 * falls back to English. Detection is read-only: an automatically detected language
 * is never written to `pc-builder-lang`.
 */

const LANG_KEY = 'pc-builder-lang'

/** A `Navigator`-shaped stub: only the language fields detection reads. */
const nav = (languages: unknown, language?: unknown) => ({ languages, language } as unknown as Navigator)

beforeEach(() => { localStorage.removeItem(LANG_KEY) })
afterEach(() => {
  localStorage.removeItem(LANG_KEY)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('browser language detection', () => {
  it.each([
    ['ru-RU', 'ru'],
    ['ru', 'ru'],
    ['RU-ru', 'ru'],
    ['ru_BY', 'ru'],
    ['en-US', 'en'],
    ['en', 'en'],
    ['de-DE', 'en'],
    ['uk-UA', 'en'],
    ['zh-Hans-CN', 'en'],
  ])('maps the primary preference %s to %s', (code, expected) => {
    expect(detectBrowserLanguage(nav([code], code))).toBe(expected)
  })

  it('only the primary preference decides', () => {
    expect(detectBrowserLanguage(nav(['ru-RU', 'en-US'], 'en-US'))).toBe('ru')
    expect(detectBrowserLanguage(nav(['en-US', 'ru-RU'], 'ru-RU'))).toBe('en')
  })

  it('falls back to navigator.language when no list is exposed', () => {
    expect(detectBrowserLanguage(nav(undefined, 'ru-RU'))).toBe('ru')
    expect(detectBrowserLanguage(nav([], 'ru'))).toBe('ru')
    expect(detectBrowserLanguage(nav(undefined, 'fr-FR'))).toBe('en')
  })

  it('defaults to English for missing, empty or malformed preferences', () => {
    // An explicit argument replaces the environment: nothing to read means English.
    expect(detectBrowserLanguage(nav(undefined))).toBe('en')
    expect(detectBrowserLanguage(nav([''], ''))).toBe('en')
    expect(detectBrowserLanguage(nav([null, 42], undefined))).toBe('en')
    expect(detectBrowserLanguage(nav('ru-RU', ''))).toBe('en')
  })

  it('uses the ambient browser when the argument is omitted, and English without one', () => {
    // No argument means “the current window”: the suite fixture reports Russian.
    expect(detectBrowserLanguage()).toBe('ru')
    // A runtime without a navigator at all cannot ask the browser: English.
    vi.stubGlobal('navigator', undefined)
    expect(detectBrowserLanguage()).toBe('en')
  })

  it('defaults to English when the browser preference cannot be read', () => {
    const throwing = Object.defineProperty({}, 'languages', { get() { throw new Error('blocked') } }) as Navigator
    expect(detectBrowserLanguage(throwing)).toBe('en')
  })
})

describe('initial language', () => {
  const withBrowserLanguages = (languages: string[]) => {
    Object.defineProperty(window.navigator, 'languages', { configurable: true, value: languages })
  }

  afterEach(() => {
    // jsdom reports a single English preference again.
    Object.defineProperty(window.navigator, 'languages', { configurable: true, value: ['en-US', 'en'] })
    Object.defineProperty(window.navigator, 'language', { configurable: true, value: 'en-US' })
  })

  it('a saved choice always beats the browser language', () => {
    localStorage.setItem(LANG_KEY, 'en')
    withBrowserLanguages(['ru-RU'])
    expect(initialLanguage()).toBe('en')

    localStorage.setItem(LANG_KEY, 'ru')
    withBrowserLanguages(['en-US'])
    expect(initialLanguage()).toBe('ru')
  })

  it('uses the browser language when nothing is saved', () => {
    withBrowserLanguages(['ru-RU'])
    expect(initialLanguage()).toBe('ru')

    withBrowserLanguages(['en-GB'])
    expect(initialLanguage()).toBe('en')

    withBrowserLanguages(['ja-JP'])
    expect(initialLanguage()).toBe('en')
  })

  it('defaults to English when the browser exposes no language at all', () => {
    Object.defineProperty(window.navigator, 'languages', { configurable: true, value: [] })
    Object.defineProperty(window.navigator, 'language', { configurable: true, value: '' })
    expect(initialLanguage()).toBe('en')
  })

  it('never persists an automatically detected language', () => {
    withBrowserLanguages(['ru-RU'])
    expect(initialLanguage()).toBe('ru')
    expect(localStorage.getItem(LANG_KEY)).toBeNull()

    withBrowserLanguages(['en-US'])
    expect(initialLanguage()).toBe('en')
    expect(localStorage.getItem(LANG_KEY)).toBeNull()
  })

  it('ignores an unsupported saved value and falls through to the browser', () => {
    localStorage.setItem(LANG_KEY, 'de')
    withBrowserLanguages(['ru-RU'])
    expect(savedLanguage()).toBeUndefined()
    expect(initialLanguage()).toBe('ru')
  })

  it('survives an unreadable localStorage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    withBrowserLanguages(['ru-RU'])
    expect(savedLanguage()).toBeUndefined()
    expect(initialLanguage()).toBe('ru')
  })
})
