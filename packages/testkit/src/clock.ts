import type { Clock } from '@cadence/domain'

export class TestClock implements Clock {
  private currentTime: number

  constructor(initialTime: Date | number = new Date('2026-01-01T00:00:00Z')) {
    this.currentTime = typeof initialTime === 'number'
      ? initialTime
      : initialTime.getTime()
  }

  now(): Date {
    return new Date(this.currentTime)
  }

  nowInstant(): number {
    return this.currentTime
  }

  advance(ms: number): void {
    this.currentTime += ms
  }

  advanceDays(days: number): void {
    this.currentTime += days * 24 * 60 * 60 * 1000
  }

  set(time: Date | number): void {
    this.currentTime = typeof time === 'number'
      ? time
      : time.getTime()
  }
}
