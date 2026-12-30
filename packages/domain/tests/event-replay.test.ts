import type { PaymentEvent } from '../src/payment-events'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { derivePaymentState } from '../src/payment-events'

describe('invariant I5: Event Replay Determinism', () => {
  it('derives identical state regardless of event ordering and duplicates', () => {
    const baseDate = new Date('2026-01-01T00:00:00Z')

    const eventArb = fc.record({
      eventId: fc.uuid(),
      eventType: fc.constantFrom('charge.pending', 'charge.succeeded', 'charge.failed', 'refund.succeeded' as const),
      invoiceId: fc.constant('inv_123'),
      amount: fc.bigInt({ min: 100n, max: 10000n }),
      currency: fc.constant('USD'),
      occurredAt: fc.integer({ min: 0, max: 5000 }).map(ms => new Date(baseDate.getTime() + ms)),
    })

    fc.assert(
      fc.property(fc.array(eventArb, { minLength: 1, maxLength: 10 }), (events) => {
        const canonicalEvents: PaymentEvent[] = [
          {
            eventId: 'ev_charge',
            eventType: 'charge.succeeded',
            invoiceId: 'inv_123',
            amount: 5000n,
            currency: 'USD',
            occurredAt: baseDate,
          },
          ...events,
        ]

        const canonicalState = derivePaymentState(canonicalEvents)

        const shuffledAndDuped = [
          ...canonicalEvents,
          ...canonicalEvents.slice(0, 2),
        ]
        shuffledAndDuped.sort(() => Math.random() - 0.5)

        const testState = derivePaymentState(shuffledAndDuped)

        expect(testState.status).toEqual(canonicalState.status)
        expect(testState.chargedAmount).toEqual(canonicalState.chargedAmount)
        expect(testState.refundedAmount).toEqual(canonicalState.refundedAmount)
        expect(testState.netCollected).toEqual(canonicalState.netCollected)
        expect(testState.appliedEventIds.sort()).toEqual(canonicalState.appliedEventIds.sort())
      }),
      { numRuns: 100 },
    )
  })
})
