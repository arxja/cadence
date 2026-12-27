export type SubscriptionState = 'trialing' | 'active' | 'past_due' | 'canceled'

export type SubscriptionEvent
  = | 'convert_trial'
    | 'payment_failed'
    | 'payment_succeeded'
    | 'cancel'

export class InvalidSubscriptionTransitionError extends Error {
  constructor(
    public readonly currentState: SubscriptionState,
    public readonly event: SubscriptionEvent,
  ) {
    super(`Invalid subscription transition from '${currentState}' with event '${event}'`)
    this.name = 'InvalidSubscriptionTransitionError'
  }
}

const TRANSITIONS: Record<SubscriptionState, Partial<Record<SubscriptionEvent, SubscriptionState>>> = {
  trialing: {
    convert_trial: 'active',
    cancel: 'canceled',
  },
  active: {
    payment_failed: 'past_due',
    cancel: 'canceled',
  },
  past_due: {
    payment_succeeded: 'active',
    cancel: 'canceled',
  },
  canceled: {},
}

export function transition(state: SubscriptionState, event: SubscriptionEvent): SubscriptionState {
  const nextState = TRANSITIONS[state]?.[event]
  if (!nextState) {
    throw new InvalidSubscriptionTransitionError(state, event)
  }
  return nextState
}
