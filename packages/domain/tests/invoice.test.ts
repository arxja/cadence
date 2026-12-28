import { describe, expect, it } from 'vitest'
import { calculateInvoiceTotal, calculateLineItemAmount, InvalidInvoiceTransitionError, transitionInvoice } from '../src/invoice'

describe('invoice domain logic', () => {
  it('handles valid invoice state transitions', () => {
    expect(transitionInvoice('draft', 'finalize')).toBe('open')
    expect(transitionInvoice('open', 'pay')).toBe('paid')
    expect(transitionInvoice('open', 'void')).toBe('void')
    expect(transitionInvoice('open', 'mark_uncollectible')).toBe('uncollectible')
    expect(transitionInvoice('uncollectible', 'pay')).toBe('paid')
    expect(transitionInvoice('uncollectible', 'void')).toBe('void')
  })

  it('rejects invalid invoice state transitions', () => {
    expect(() => transitionInvoice('draft', 'pay')).toThrow(InvalidInvoiceTransitionError)
    expect(() => transitionInvoice('paid', 'void')).toThrow(InvalidInvoiceTransitionError)
    expect(() => transitionInvoice('void', 'finalize')).toThrow(InvalidInvoiceTransitionError)
  })

  it('calculates line item amounts and invoice totals correctly', () => {
    const item1 = {
      description: 'Monthly Subscription',
      unitAmount: 3000n,
      quantity: 1n,
      amount: calculateLineItemAmount(3000n, 1n),
    }
    const item2 = {
      description: 'Add-on',
      unitAmount: 500n,
      quantity: 2n,
      amount: calculateLineItemAmount(500n, 2n),
    }

    expect(item1.amount).toBe(3000n)
    expect(item2.amount).toBe(1000n)

    const total = calculateInvoiceTotal([item1, item2])
    expect(total).toBe(4000n)
  })
})
