import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { addInterval, calculatePeriod } from '../src/period'

describe('period calculation & time semantics', () => {
  it('handles month-end anchoring (Jan 31 -> Feb 28/29 -> Mar 31, and Apr 30 -> May 31)', () => {
    // 2023 is non-leap year: Jan 31, 2023 -> Feb 28, 2023 -> Mar 31, 2023
    const jan31 = new Date(Date.UTC(2023, 0, 31, 12, 0, 0))
    const p0 = calculatePeriod(jan31, 'UTC', 0)
    const p1 = calculatePeriod(jan31, 'UTC', 1)
    const p2 = calculatePeriod(jan31, 'UTC', 2)

    expect(p0.start.getUTCMonth()).toBe(0) // January
    expect(p0.start.getUTCDate()).toBe(31)

    expect(p1.start.getUTCMonth()).toBe(1) // February
    expect(p1.start.getUTCDate()).toBe(28)

    expect(p2.start.getUTCMonth()).toBe(2) // March
    expect(p2.start.getUTCDate()).toBe(31)

    // 2024 is leap year: Jan 31, 2024 -> Feb 29, 2024 -> Mar 31, 2024
    const jan31Leap = new Date(Date.UTC(2024, 0, 31, 12, 0, 0))
    const p1Leap = calculatePeriod(jan31Leap, 'UTC', 1)
    expect(p1Leap.start.getUTCMonth()).toBe(1) // February
    expect(p1Leap.start.getUTCDate()).toBe(29)

    // April 30 (month end) -> May 31 (month end)
    const apr30 = new Date(Date.UTC(2023, 3, 30, 12, 0, 0))
    const pMay = calculatePeriod(apr30, 'UTC', 1)
    expect(pMay.start.getUTCMonth()).toBe(4) // May
    expect(pMay.start.getUTCDate()).toBe(31)
  }, 30_000)

  it('validates periodsToAdd rejects non-finite integers with RangeError', () => {
    const d = new Date()
    expect(() => addInterval(d, 'UTC', Number.NaN)).toThrow(RangeError)
    expect(() => addInterval(d, 'UTC', Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(() => addInterval(d, 'UTC', 1.5)).toThrow(RangeError)
  })

  it('preserves milliseconds and exact instant on zero periodsToAdd', () => {
    const anchor = new Date('2023-01-15T12:34:56.789Z')
    const res = addInterval(anchor, 'UTC', 0)
    expect(res.getTime()).toBe(anchor.getTime())
    expect(res.getUTCMilliseconds()).toBe(789)
  })

  it('i7: Contiguous periods property test (no gap, no overlap across timezones and month-ends)', () => {
    const timezones = [
      'UTC',
      'America/New_York',
      'Europe/London',
      'Asia/Tokyo',
    ]

    fc.assert(
      fc.property(
        fc.date({
          min: new Date('2020-01-01T00:00:00Z'),
          max: new Date('2030-01-01T00:00:00Z'),
        }),
        fc.constantFrom(...timezones),
        fc.integer({ min: 0, max: 12 }),
        (startDate: Date, timeZone: string, periodIndex: number) => {
          if (Number.isNaN(startDate.getTime()))
            return true

          const pCurrent = calculatePeriod(startDate, timeZone, periodIndex, 'month')
          const pNext = calculatePeriod(startDate, timeZone, periodIndex + 1, 'month')

          // No gap, no overlap: current.end must exactly equal next.start
          expect(pCurrent.end.getTime()).toBe(pNext.start.getTime())
        },
      ),
      { numRuns: 200 },
    )
  })
})
