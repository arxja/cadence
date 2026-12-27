export interface Clock {
  now: () => Date
  nowInstant: () => number
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date()
  }

  nowInstant(): number {
    return Date.now()
  }
}

export function timestampToDate(ms: number): Date {
  return new Date(ms)
}

export function utcDate(
  year: number,
  month: number,
  day: number,
  hour: number = 0,
  minute: number = 0,
  second: number = 0,
): Date {
  return new Date(Date.UTC(year, month, day, hour, minute, second))
}
