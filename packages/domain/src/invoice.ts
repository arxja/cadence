import type { Money } from './money'

export type InvoiceState = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible'

export type InvoiceEvent
  = | 'finalize'
    | 'pay'
    | 'void'
    | 'mark_uncollectible'

export class InvalidInvoiceTransitionError extends Error {
  constructor(
    public readonly currentState: InvoiceState,
    public readonly event: InvoiceEvent,
  ) {
    super(`Invalid invoice transition from '${currentState}' with event '${event}'`)
    this.name = 'InvalidInvoiceTransitionError'
  }
}

const TRANSITIONS: Record<InvoiceState, Partial<Record<InvoiceEvent, InvoiceState>>> = {
  draft: {
    finalize: 'open',
  },
  open: {
    pay: 'paid',
    void: 'void',
    mark_uncollectible: 'uncollectible',
  },
  uncollectible: {
    pay: 'paid',
    void: 'void',
  },
  paid: {},
  void: {},
}

export function transitionInvoice(state: InvoiceState, event: InvoiceEvent): InvoiceState {
  const nextState = TRANSITIONS[state]?.[event]
  if (!nextState) {
    throw new InvalidInvoiceTransitionError(state, event)
  }
  return nextState
}

export interface InvoiceLineItem {
  id?: string
  description: string
  unitAmount: Money
  quantity: bigint
  amount: Money
}

export function calculateLineItemAmount(unitAmount: Money, quantity: bigint): Money {
  return unitAmount * quantity
}

export function calculateInvoiceTotal(lineItems: InvoiceLineItem[]): Money {
  return lineItems.reduce((acc, item) => acc + item.amount, 0n)
}
