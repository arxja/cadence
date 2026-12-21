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
