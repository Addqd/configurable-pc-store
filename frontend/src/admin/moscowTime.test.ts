import { afterEach, describe, expect, it, vi } from 'vitest'
import { moscowFieldsFromTimestamp, moscowTimestamp } from './moscowTime'

/**
 * The conversion must not follow the computer's clock, so the device time zone
 * is stubbed explicitly. A test that only re-reads the entry in the host zone
 * would pass on a Moscow machine no matter how the helper is implemented.
 */
const useDeviceTimeZone = (zone: string) => vi.stubEnv('TZ', zone)

const localHoursOf = (iso: string) => new Date(iso).getHours()

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('moscowFieldsFromTimestamp', () => {
  it('reads the stored UTC timestamp as Moscow date and time', () => {
    expect(moscowFieldsFromTimestamp('2026-10-12T10:00:00Z')).toEqual({ date: '2026-10-12', time: '13:00' })
  })

  it('moves to the next Moscow day when the UTC timestamp crosses Moscow midnight', () => {
    expect(moscowFieldsFromTimestamp('2026-10-11T22:30:00Z')).toEqual({ date: '2026-10-12', time: '01:30' })
  })

  it('handles the New Year boundary in both directions', () => {
    expect(moscowFieldsFromTimestamp('2026-12-31T21:30:00Z')).toEqual({ date: '2027-01-01', time: '00:30' })
    expect(moscowFieldsFromTimestamp('2026-12-31T20:59:00Z')).toEqual({ date: '2026-12-31', time: '23:59' })
    expect(moscowFieldsFromTimestamp('2027-01-01T00:00:00Z')).toEqual({ date: '2027-01-01', time: '03:00' })
  })

  it('starts a new review from the current Moscow date and time, not the device date', () => {
    useDeviceTimeZone('America/New_York')
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-11T22:30:00Z'))

    // The device clock is still on 11 October while Moscow is already past midnight.
    expect(new Date().getDate()).toBe(11)
    expect(moscowFieldsFromTimestamp(null)).toEqual({ date: '2026-10-12', time: '01:30' })
  })

  it('falls back to the current Moscow time for an unusable stored value', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-12T10:00:00Z'))

    expect(moscowFieldsFromTimestamp('not-a-date')).toEqual({ date: '2026-10-12', time: '13:00' })
    expect(moscowFieldsFromTimestamp('')).toEqual({ date: '2026-10-12', time: '13:00' })
  })
})

describe('moscowTimestamp', () => {
  it('turns entered Moscow wall-clock time into the stored UTC timestamp', () => {
    expect(moscowTimestamp('2026-10-12', '13:00')).toBe('2026-10-12T10:00:00.000Z')
  })

  it('handles the New Year boundary in both directions', () => {
    expect(moscowTimestamp('2027-01-01', '00:30')).toBe('2026-12-31T21:30:00.000Z')
    expect(moscowTimestamp('2026-12-31', '23:59')).toBe('2026-12-31T20:59:00.000Z')
    expect(moscowTimestamp('2027-01-01', '00:00')).toBe('2026-12-31T21:00:00.000Z')
  })

  it('accepts a real leap day and rejects a leap day of a common year', () => {
    expect(moscowTimestamp('2024-02-29', '12:00')).toBe('2024-02-29T09:00:00.000Z')
    expect(moscowTimestamp('2025-02-29', '12:00')).toBeNull()
    expect(moscowTimestamp('2026-02-29', '12:00')).toBeNull()
  })

  it('uses the zone rules of the entered date instead of a fixed +03:00', () => {
    // Moscow was UTC+4 from 2011 to 2014, so a historical date must not be
    // converted with today's offset.
    expect(moscowTimestamp('2013-06-01', '12:00')).toBe('2013-06-01T08:00:00.000Z')
    expect(moscowFieldsFromTimestamp('2013-06-01T08:00:00Z')).toEqual({ date: '2013-06-01', time: '12:00' })
  })

  it.each([
    ['2026-02-30', '13:00'],
    ['2026-04-31', '13:00'],
    ['2026-13-01', '13:00'],
    ['2026-00-10', '13:00'],
    ['2026-10-00', '13:00'],
    ['2026-10-32', '13:00'],
    ['26-10-12', '13:00'],
    ['2026-1-12', '13:00'],
    ['12.10.2026', '13:00'],
    ['', '13:00'],
    ['2026-10-12', '24:00'],
    ['2026-10-12', '23:60'],
    ['2026-10-12', '13:60'],
    ['2026-10-12', '9:00'],
    ['2026-10-12', '13:0'],
    ['2026-10-12', '13:00:00'],
    ['2026-10-12', ''],
  ])('rejects the impossible or malformed entry %s %s', (date, time) => {
    expect(moscowTimestamp(date, time)).toBeNull()
  })

  it('round-trips every minute-precision value it produces', () => {
    for (const [date, time] of [['2026-10-12', '13:00'], ['2026-01-01', '00:00'], ['2026-06-15', '23:59']]) {
      const iso = moscowTimestamp(date, time)
      expect(iso).not.toBeNull()
      expect(moscowFieldsFromTimestamp(iso as string)).toEqual({ date, time })
      expect(new Date(iso as string).toISOString()).toBe(iso)
    }
  })
})

describe('device time zone independence', () => {
  it('really changes the device clock used by the test', () => {
    // Control for the test below: without this, "independent of the device zone"
    // would be indistinguishable from "computed in the host zone".
    useDeviceTimeZone('America/New_York')
    expect(localHoursOf('2026-10-12T10:00:00Z')).toBe(6)
    useDeviceTimeZone('Asia/Tokyo')
    expect(localHoursOf('2026-10-12T10:00:00Z')).toBe(19)
    useDeviceTimeZone('Europe/Oslo')
    expect(localHoursOf('2026-10-12T10:00:00Z')).toBe(12)
  })

  it('converts identically in Moscow, Oslo, Amsterdam, New York and UTC', () => {
    for (const zone of ['Europe/Moscow', 'Europe/Oslo', 'Europe/Amsterdam', 'America/New_York', 'UTC']) {
      useDeviceTimeZone(zone)
      expect(moscowFieldsFromTimestamp('2026-10-12T10:00:00Z')).toEqual({ date: '2026-10-12', time: '13:00' })
      expect(moscowTimestamp('2026-10-12', '13:00')).toBe('2026-10-12T10:00:00.000Z')
      expect(moscowFieldsFromTimestamp('2026-12-31T21:30:00Z')).toEqual({ date: '2027-01-01', time: '00:30' })
      expect(moscowTimestamp('2027-01-01', '00:30')).toBe('2026-12-31T21:30:00.000Z')
    }
  })
})
