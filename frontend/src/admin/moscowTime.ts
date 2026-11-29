/**
 * Calendar fields of the store's time zone.
 *
 * Every administrative timestamp is presented and entered as Moscow wall-clock
 * time, exactly like the public review dates. Reading the fields and building a
 * timestamp therefore go through the IANA zone rules instead of the device
 * clock, so an administrator in another time zone edits the same value a
 * visitor sees.
 */
const MOSCOW_TIME_ZONE = 'Europe/Moscow'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TIME_PATTERN = /^\d{2}:\d{2}$/

export interface WallClockFields {
  /** `YYYY-MM-DD` in the store's time zone. */
  date: string
  /** `HH:mm` in the store's time zone. */
  time: string
}

interface WallClockParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

/**
 * `formatToParts` is used instead of parsing a localized string: the numbers are
 * read as numbers, so the interface language or a device locale cannot smuggle
 * separators into the result. `hourCycle: 'h23'` keeps midnight at `00`, never
 * `24`.
 */
const fieldsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: MOSCOW_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const pad2 = (value: number): string => String(value).padStart(2, '0')

function wallClockParts(instant: Date): WallClockParts | null {
  if (Number.isNaN(instant.getTime())) return null
  const parts = fieldsFormatter.formatToParts(instant)
  const read = (type: keyof WallClockParts): number =>
    Number(parts.find((part) => part.type === type)?.value)
  const values: WallClockParts = {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  }
  return Object.values(values).every((value) => Number.isInteger(value)) ? values : null
}

function fieldsOf(parts: WallClockParts): WallClockFields {
  return {
    date: `${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)}`,
    time: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
  }
}

/**
 * Offset of the store's time zone at one instant, in milliseconds.
 *
 * The wall clock the zone shows at that instant is compared with the instant
 * itself, so the offset comes from the zone rules that actually apply there —
 * historical Moscow dates keep their real offset instead of an assumed `+03:00`.
 */
function zoneOffsetMs(instant: number): number | null {
  const parts = wallClockParts(new Date(instant))
  if (!parts) return null
  const wallClockAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  // The parts carry minutes, so the instant is compared at the same precision.
  return wallClockAsUtc - Math.floor(instant / 60_000) * 60_000
}

/**
 * Store-zone date and time of a stored timestamp, for the `date` and `time`
 * controls. A missing or unparsable value falls back to the current store-zone
 * time, which is what a new review starts from.
 */
export function moscowFieldsFromTimestamp(value: string | null): WallClockFields {
  const parsed = value ? new Date(value) : new Date()
  const parts = wallClockParts(Number.isNaN(parsed.getTime()) ? new Date() : parsed)
  return parts ? fieldsOf(parts) : { date: '', time: '' }
}

/**
 * Stored UTC timestamp for an entered store-zone date and time, or `null` when
 * the entry is not a real calendar day/time.
 *
 * The wall clock is first read as if it were UTC, then shifted by the offset the
 * zone has around that moment; the rounded result is confirmed by converting it
 * back. A wall clock that does not exist (skipped by a zone transition) and an
 * impossible day such as `2026-02-30` therefore come back as `null` instead of
 * being silently normalized into a different moment.
 */
export function moscowTimestamp(date: string, time: string): string | null {
  if (!DATE_PATTERN.test(date) || !TIME_PATTERN.test(time)) return null
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  if (hour > 23 || minute > 59) return null

  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour, minute)
  const calendar = new Date(wallClockAsUtc)
  // `Date.UTC` rolls impossible days (and two-digit years) over, so the day is
  // accepted only when it survives the round trip unchanged.
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null
  }

  const initialOffset = zoneOffsetMs(wallClockAsUtc)
  if (initialOffset === null) return null
  let instant = wallClockAsUtc - initialOffset
  const settledOffset = zoneOffsetMs(instant)
  if (settledOffset === null) return null
  if (settledOffset !== initialOffset) instant = wallClockAsUtc - settledOffset

  const roundTrip = wallClockParts(new Date(instant))
  if (!roundTrip || fieldsOf(roundTrip).date !== date || fieldsOf(roundTrip).time !== time) return null
  return new Date(instant).toISOString()
}
