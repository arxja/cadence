import type { Money } from './money'

export type PaymentEventType = 'charge.pending' | 'charge.succeeded' | 'charge.failed' | 'refund.succeeded'

export interface PaymentEvent {
  eventId: string
  eventType: PaymentEventType
  paymentId?: string
  providerChargeId?: string
  invoiceId: string
  amount: Money
  currency: string
  occurredAt: Date
}

export type PaymentState = 'pending' | 'unknown' | 'succeeded' | 'failed' | 'refunded'

export interface DerivedPaymentState {
  status: PaymentState
  chargedAmount: Money
  refundedAmount: Money
  netCollected: Money
  appliedEventIds: string[]
  appliedRefundEventIds: string[]
}

const EVENT_PRECEDENCE: Record<PaymentEventType, number> = {
  'charge.pending': 0,
  'charge.succeeded': 1,
  'charge.failed': 1,
  'refund.succeeded': 2,
}

interface FoldState {
  status: PaymentState
  chargedAmount: Money
  refundedAmount: Money
  appliedEventIds: string[]
  appliedRefundEventIds: string[]
  hasChargeSucceeded: boolean
  hasChargeFailed: boolean
  pendingRefunds: PaymentEvent[]
}

function compareEvents(a: PaymentEvent, b: PaymentEvent): number {
  const timeDiff = a.occurredAt.getTime() - b.occurredAt.getTime()
  if (timeDiff !== 0) {
    return timeDiff
  }

  const precA = EVENT_PRECEDENCE[a.eventType] ?? 0
  const precB = EVENT_PRECEDENCE[b.eventType] ?? 0
  const precDiff = precA - precB
  if (precDiff !== 0) {
    return precDiff
  }

  return a.eventId.localeCompare(b.eventId)
}

function applyRefundAmount(state: FoldState, ev: PaymentEvent) {
  if (state.appliedRefundEventIds.includes(ev.eventId)) {
    return
  }
  state.refundedAmount = (state.refundedAmount + ev.amount) as Money
  state.appliedRefundEventIds.push(ev.eventId)
  state.appliedEventIds.push(ev.eventId)
}

function applyChargePending(state: FoldState, ev: PaymentEvent) {
  if (!state.hasChargeSucceeded && !state.hasChargeFailed) {
    state.status = 'pending'
  }
  state.chargedAmount = ev.amount
  state.appliedEventIds.push(ev.eventId)
}

function applyChargeSucceeded(state: FoldState, ev: PaymentEvent) {
  state.hasChargeSucceeded = true
  state.hasChargeFailed = false
  state.status = 'succeeded'
  state.chargedAmount = ev.amount
  state.appliedEventIds.push(ev.eventId)

  for (const refundEvent of state.pendingRefunds) {
    applyRefundAmount(state, refundEvent)
  }
  state.pendingRefunds.length = 0

  if (state.refundedAmount > 0n && state.refundedAmount >= state.chargedAmount) {
    state.status = 'refunded'
  }
}

function applyChargeFailed(state: FoldState, ev: PaymentEvent) {
  state.hasChargeFailed = true
  if (!state.hasChargeSucceeded) {
    state.status = 'failed'
  }
  state.appliedEventIds.push(ev.eventId)
}

function applyRefundSucceeded(state: FoldState, ev: PaymentEvent) {
  if (!state.hasChargeSucceeded) {
    state.pendingRefunds.push(ev)
    return
  }

  applyRefundAmount(state, ev)
  if (state.chargedAmount > 0n && state.refundedAmount >= state.chargedAmount) {
    state.status = 'refunded'
  }
}

function foldEvent(state: FoldState, ev: PaymentEvent) {
  switch (ev.eventType) {
    case 'charge.pending':
      applyChargePending(state, ev)
      break
    case 'charge.succeeded':
      applyChargeSucceeded(state, ev)
      break
    case 'charge.failed':
      applyChargeFailed(state, ev)
      break
    case 'refund.succeeded':
      applyRefundSucceeded(state, ev)
      break
  }
}

export function derivePaymentState(events: readonly PaymentEvent[]): DerivedPaymentState {
  const uniqueEventsMap = new Map<string, PaymentEvent>()
  for (const ev of events) {
    if (!uniqueEventsMap.has(ev.eventId)) {
      uniqueEventsMap.set(ev.eventId, ev)
    }
  }

  const uniqueEvents = Array.from(uniqueEventsMap.values())
  uniqueEvents.sort(compareEvents)

  const state: FoldState = {
    status: 'pending',
    chargedAmount: 0n,
    refundedAmount: 0n,
    appliedEventIds: [],
    appliedRefundEventIds: [],
    hasChargeSucceeded: false,
    hasChargeFailed: false,
    pendingRefunds: [],
  }

  for (const ev of uniqueEvents) {
    foldEvent(state, ev)
  }

  return {
    status: state.status,
    chargedAmount: state.chargedAmount,
    refundedAmount: state.refundedAmount,
    netCollected: (state.chargedAmount - state.refundedAmount) as Money,
    appliedEventIds: state.appliedEventIds,
    appliedRefundEventIds: state.appliedRefundEventIds,
  }
}
