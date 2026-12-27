import { describe, expect, it } from 'vitest'
import { InvalidSubscriptionTransitionError, transition } from '../src/subscription'

describe('subscription state machine', () => {
  it('allows valid transitions', () => {
    expect(transition('trialing', 'convert_trial')).toBe('active')
    expect(transition('trialing', 'cancel')).toBe('canceled')
    expect(transition('active', 'payment_failed')).toBe('past_due')
    expect(transition('active', 'cancel')).toBe('canceled')
    expect(transition('past_due', 'payment_succeeded')).toBe('active')
    expect(transition('past_due', 'cancel')).toBe('canceled')
  })

  it('throws InvalidSubscriptionTransitionError on invalid transitions', () => {
    expect(() => transition('trialing', 'payment_failed')).toThrow(InvalidSubscriptionTransitionError)
    expect(() => transition('canceled', 'cancel')).toThrow(InvalidSubscriptionTransitionError)
    expect(() => transition('active', 'convert_trial')).toThrow(InvalidSubscriptionTransitionError)
  })
})
