/**
 * Deterministic browser language for the test suite.
 *
 * The application now starts in the language of the browser (`ru` / `ru-*` →
 * Russian, everything else → English) unless the visitor saved an explicit choice.
 * jsdom reports `en-US`, which would flip every suite that asserts the Russian
 * storefront wording, so this fixture declares a Russian browser preference before any
 * module — including `i18n` — is imported. It is the first configured setup file.
 *
 * Tests that verify the detection rules themselves override these properties.
 */
Object.defineProperty(window.navigator, 'languages', { configurable: true, value: ['ru-RU', 'ru'] })
Object.defineProperty(window.navigator, 'language', { configurable: true, value: 'ru-RU' })
