import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from './index'
import { knownError, knownErrorKey, localeDate, localeDateTime, relativeSavedDate } from './format'

/**
 * Every public timestamp is presented in Moscow time regardless of the host or
 * browser zone, so the fixtures below are chosen where Moscow and UTC disagree
 * about the calendar day: `2026-10-12T22:30:00Z` is already 13 October in Moscow.
 */
const iso = (utc: string) => Date.parse(utc)

beforeEach(async () => { await i18n.changeLanguage('ru') })

afterEach(async () => {
  vi.useRealTimers()
  await i18n.changeLanguage('ru')
})

describe('localeDateTime', () => {
  it('shows the Moscow date and time without seconds for a UTC timestamp', () => {
    // 10:00 UTC is 13:00 in Moscow.
    expect(localeDateTime('2026-10-12T10:00:00Z')).toBe('12.10.2026, 13:00')
  })

  it('never exposes the technical parts of a timestamp', () => {
    const formatted = localeDateTime('2026-10-12T10:00:00Z')
    expect(formatted).not.toContain('T')
    expect(formatted).not.toContain('Z')
    expect(formatted).not.toContain(':00:00')
  })

  it('rolls the calendar day over at Moscow midnight, not at UTC midnight', () => {
    expect(localeDateTime('2026-10-12T22:30:00Z')).toBe('13.10.2026, 01:30')
    expect(localeDateTime('2026-10-12T20:59:00Z')).toBe('12.10.2026, 23:59')
  })

  it('accepts a numeric timestamp as well as a string', () => {
    expect(localeDateTime(iso('2026-10-12T10:00:00Z'))).toBe('12.10.2026, 13:00')
  })

  it('follows the active interface language', async () => {
    await i18n.changeLanguage('en')
    expect(localeDateTime('2026-10-12T10:00:00Z')).toBe('12/10/2026, 13:00')
  })

  it.each(['', 'не время', '2026-13-45', 'вчера'])('returns an empty string for the invalid value %j', (value) => {
    expect(localeDateTime(value)).toBe('')
  })

  it('returns an empty string for an invalid numeric timestamp instead of throwing', () => {
    expect(localeDateTime(Number.NaN)).toBe('')
  })
})

describe('localeDate', () => {
  it('keeps the date-only granularity in Moscow time', () => {
    // 22:30 UTC is the 13th in Moscow; an order label stays date-only.
    expect(localeDate(iso('2026-10-12T22:30:00Z'))).toBe('13.10.2026')
    expect(localeDate(iso('2026-10-12T10:00:00Z'))).toBe('12.10.2026')
  })

  it('follows the active interface language', async () => {
    await i18n.changeLanguage('en')
    expect(localeDate(iso('2026-10-12T10:00:00Z'))).toBe('12/10/2026')
  })
})

describe('relativeSavedDate', () => {
  /** Moscow wall clock: `2026-10-13T00:10:00+03:00` is `2026-10-12T21:10:00Z`. */
  const setMoscowNow = (wallClock: string) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${wallClock}+03:00`))
  }

  it('says "Вчера" for a build saved 20 minutes earlier on the previous Moscow day', () => {
    // Saved 12 October 23:50 Moscow, now 13 October 00:10 Moscow: 20 minutes of
    // elapsed time, but a different calendar day.
    setMoscowNow('2026-10-13T00:10:00')
    expect(relativeSavedDate(iso('2026-10-12T20:50:00Z'))).toBe('Вчера')
  })

  it('says "Сегодня" for the same Moscow calendar day at a different hour', () => {
    setMoscowNow('2026-10-13T23:00:00')
    // 00:30 Moscow on the 13th is 21:30 UTC on the 12th: the same Moscow day.
    expect(relativeSavedDate(iso('2026-10-12T21:30:00Z'))).toBe('Сегодня')
  })

  it('compares Moscow days, not UTC or device days', () => {
    // Now is 13 October 12:00 Moscow; saved 13 October 01:30 Moscow (22:30 UTC on
    // the 12th). UTC day arithmetic would say "Вчера", Moscow says "Сегодня".
    setMoscowNow('2026-10-13T12:00:00')
    expect(relativeSavedDate(iso('2026-10-12T22:30:00Z'))).toBe('Сегодня')
  })

  it('crosses the New Year boundary in Moscow time', () => {
    setMoscowNow('2027-01-01T01:00:00')
    // 31 December 2026, 22:00 Moscow: three hours ago, but the previous year.
    expect(relativeSavedDate(iso('2026-12-31T19:00:00Z'))).toBe('Вчера')
  })

  it('counts two to six Moscow calendar days with localized plurals', () => {
    setMoscowNow('2026-10-13T12:00:00')
    expect(relativeSavedDate(iso('2026-10-10T06:00:00Z'))).toBe('3 дня назад')
    expect(relativeSavedDate(iso('2026-10-07T06:00:00Z'))).toBe('6 дней назад')
  })

  it('falls back to the localized absolute date from seven days on', () => {
    setMoscowNow('2026-10-13T12:00:00')
    const saved = iso('2026-10-06T06:00:00Z')
    expect(relativeSavedDate(saved)).toBe(localeDate(saved))
    expect(relativeSavedDate(saved)).toBe('06.10.2026')
  })

  it('uses the Moscow calendar date for the absolute fallback too', () => {
    setMoscowNow('2026-10-13T12:00:00')
    // 1 September 22:30 Moscow: the Moscow date must be shown, not the UTC one.
    expect(relativeSavedDate(iso('2026-09-01T19:30:00Z'))).toBe('01.09.2026')
  })

  it('never shows a negative "days ago" for a future timestamp', () => {
    setMoscowNow('2026-10-13T12:00:00')
    expect(relativeSavedDate(iso('2026-10-14T06:00:00Z'))).toBe('Сегодня')
    expect(relativeSavedDate(iso('2027-01-14T06:00:00Z'))).toBe('Сегодня')
  })

  it('keeps the unknown-date fallback for an invalid timestamp', () => {
    setMoscowNow('2026-10-13T12:00:00')
    expect(relativeSavedDate(Number.NaN)).toBe('Дата неизвестна')
    expect(relativeSavedDate(Number.POSITIVE_INFINITY)).toBe('Дата неизвестна')
    expect(relativeSavedDate(Number.MAX_VALUE)).toBe('Дата неизвестна')
  })

  it('uses the English resources for the same calendar-day logic', async () => {
    await i18n.changeLanguage('en')
    setMoscowNow('2026-10-13T12:00:00')
    expect(relativeSavedDate(iso('2026-10-12T22:30:00Z'))).toBe('Today')
    expect(relativeSavedDate(iso('2026-10-12T06:00:00Z'))).toBe('Yesterday')
    expect(relativeSavedDate(iso('2026-10-10T06:00:00Z'))).toBe('3 days ago')
  })
})

describe('knownError mapping', () => {
  it('classifies a recognized store message without translating it', () => {
    // The classification is pure: the same answer in either interface language, which
    // is what lets a page store it once and translate it while rendering.
    expect(knownErrorKey('Email или имя пользователя уже заняты')).toBe('auth.identifier_taken')
    expect(knownErrorKey('Неверный текущий пароль')).toBe('account.invalid_current_password')
    expect(knownErrorKey('Не удалось выполнить запрос. Попробуйте ещё раз.')).toBe('auth.request_failed')
  })

  it('leaves an unrecognized message without a key', () => {
    expect(knownErrorKey('Сервер вернул что-то нестандартное')).toBeUndefined()
    expect(knownErrorKey('')).toBeUndefined()
  })

  it('translates a recognized message at call time and keeps an unknown one intact', async () => {
    expect(knownError('Email или имя пользователя уже заняты')).toBe('Email или имя пользователя уже заняты')
    await i18n.changeLanguage('en')
    expect(knownError('Email или имя пользователя уже заняты')).toBe('Email or username is already taken')
    // Unknown text is shown exactly as it arrived, in both languages.
    expect(knownError('Сервер вернул что-то нестандартное')).toBe('Сервер вернул что-то нестандартное')
    await i18n.changeLanguage('ru')
    expect(knownError('Сервер вернул что-то нестандартное')).toBe('Сервер вернул что-то нестандартное')
  })
})
