/**
 * Pure duration description for the completed agent-activity section.
 *
 * The elapsed time is measured once for the whole customer request (submission
 * → run finish/fail/cancel), stored on the assistant message as a completed
 * millisecond value and never recalculated from the current clock. This module
 * turns that stored number into a localized i18n key + parameters.
 */

export interface DurationDescription {
  key: string
  params: Record<string, string>
}

/**
 * Values that cannot be a real elapsed time (missing, NaN, Infinity, negative)
 * are rejected instead of being displayed as invented timing.
 */
function sanitize(durationMs: number | null | undefined): number | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return null
  return durationMs
}

function secondsText(value: number, locale: string): string {
  return locale === 'en' ? value.toFixed(1) : value.toFixed(1).replace('.', ',')
}

export function describeDuration(
  durationMs: number | null | undefined,
  locale = 'ru',
): DurationDescription | null {
  const value = sanitize(durationMs)
  if (value === null) return null

  // Sub-second execution keeps a precise localized representation (0,4 с / 0.4s).
  if (value < 1000) {
    const tenths = Math.round(value / 100) / 10
    return {
      key: 'ai_chat.activity.workedSeconds',
      params: { seconds: secondsText(tenths, locale) },
    }
  }

  const totalSeconds = Math.max(1, Math.round(value / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    if (minutes > 0 && seconds > 0) {
      return {
        key: 'ai_chat.activity.workedHours',
        params: { hours: String(hours), minutes: String(minutes), seconds: String(seconds) },
      }
    }
    if (minutes > 0) {
      return {
        key: 'ai_chat.activity.workedHoursMinutes',
        params: { hours: String(hours), minutes: String(minutes) },
      }
    }
    if (seconds > 0) {
      return {
        key: 'ai_chat.activity.workedHoursSeconds',
        params: { hours: String(hours), seconds: String(seconds) },
      }
    }
    return { key: 'ai_chat.activity.workedHoursOnly', params: { hours: String(hours) } }
  }

  if (minutes > 0) {
    if (seconds > 0) {
      return {
        key: 'ai_chat.activity.workedMinutes',
        params: { minutes: String(minutes), seconds: String(seconds) },
      }
    }
    return { key: 'ai_chat.activity.workedMinutesOnly', params: { minutes: String(minutes) } }
  }

  return { key: 'ai_chat.activity.workedSeconds', params: { seconds: String(seconds) } }
}
