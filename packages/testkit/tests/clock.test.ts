import { describe, expect, it } from 'vitest'
import { TestClock } from '../src/clock'

describe('testClock', () => {
  it('advances 3 days correctly and changes now()', () => {
    const clock = new TestClock(new Date('2026-01-01T00:00:00Z'))
    const initial = clock.now().getTime()

    clock.advanceDays(3)

    const advanced = clock.now().getTime()
    expect(advanced - initial).toBe(3 * 24 * 60 * 60 * 1000)
  })
})
