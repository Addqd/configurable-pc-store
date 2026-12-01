import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import ru from './locales/ru.json'
import en from './locales/en.json'
import ruAdditions from './locales/ru.additions.json'
import enAdditions from './locales/en.additions.json'
import ruAdmin from './locales/ru.admin.json'
import enAdmin from './locales/en.admin.json'
import ruErrors from './locales/ru.errors.json'
import enErrors from './locales/en.errors.json'
import ruNotifications from './locales/ru.notifications.json'
import enNotifications from './locales/en.notifications.json'

const LANG_KEY = 'pc-builder-lang'
type I18nTree = Record<string, unknown>
function combine(base: I18nTree, additions: I18nTree): I18nTree {
  const result: I18nTree = { ...base }
  for (const [key, value] of Object.entries(additions)) {
    const previous = result[key]
    result[key] = value && typeof value === 'object' && !Array.isArray(value) &&
      previous && typeof previous === 'object' && !Array.isArray(previous)
      ? combine(previous as I18nTree, value as I18nTree)
      : value
  }
  return result
}

/** Languages the storefront ships. Anything else is presented in English. */
export type SupportedLanguage = 'ru' | 'en'
export const SUPPORTED_LANGUAGES: readonly SupportedLanguage[] = ['ru', 'en']

/**
 * The explicit language the visitor picked in `LanguageSwitcher`, if any.
 *
 * Only a manual choice is ever stored, so an automatically detected language is
 * never persisted as if the visitor had chosen it.
 */
export function savedLanguage(): SupportedLanguage | undefined {
  try {
    const lang = localStorage.getItem(LANG_KEY)
    return lang === 'ru' || lang === 'en' ? lang : undefined
  } catch { return undefined }
}

/** `ru`, `ru-RU`, `RU_ru` … are Russian; every other well-formed code is not. */
function isRussian(code: string): boolean {
  const normalized = code.trim().toLowerCase()
  return normalized === 'ru' || normalized.startsWith('ru-') || normalized.startsWith('ru_')
}

/**
 * Language of the browser itself: the visitor's primary preferred language decides
 * (`ru`/`ru-*` → Russian), and every other or unavailable preference falls back to
 * English. The web interface language is authoritative here, never the OS locale.
 */
export function detectBrowserLanguage(nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): SupportedLanguage {
  if (!nav) return 'en'
  try {
    const preferred = Array.isArray(nav.languages) ? nav.languages : []
    // `languages[0]` is the primary preference; `language` is the single-value
    // fallback for browsers that expose no list. Malformed entries are ignored.
    const primary = [...preferred, nav.language]
      .find((code): code is string => typeof code === 'string' && code.trim() !== '')
    return primary && isRussian(primary) ? 'ru' : 'en'
  } catch { return 'en' }
}

/**
 * Language the application starts in: the saved manual choice always wins, then the
 * browser preference, then English.
 */
export function initialLanguage(): SupportedLanguage {
  return savedLanguage() ?? detectBrowserLanguage()
}

i18n.use(initReactI18next).init({
  lng: initialLanguage(), fallbackLng: 'ru', supportedLngs: [...SUPPORTED_LANGUAGES],
  resources: {
    ru: { translation: combine(combine(combine(combine(ru, ruAdditions), ruAdmin), ruErrors), ruNotifications) },
    en: { translation: combine(combine(combine(combine(en, enAdditions), enAdmin), enErrors), enNotifications) },
  },
  interpolation: { escapeValue: false }, react: { useSuspense: false },
})
export function saveLanguage(lang: string): void {
  if (lang !== 'ru' && lang !== 'en') return
  try { localStorage.setItem(LANG_KEY, lang) } catch { /* unavailable */ }
}
export function getLanguage(): string { return i18n.language || 'ru' }
export { i18n }
export default i18n
