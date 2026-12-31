import type { Clock } from '@cadence/domain'
import type { ChargeResult, DeliveryMode, ProviderEvent, ProviderOutcome, RefundResult } from './outcomes'
import { timestampToDate } from '@cadence/domain'
import { signWebhookPayload } from './outcomes'

export interface ProviderSimOptions {
  clock: Clock
  webhookSecret: string
  defaultOutcome?: ProviderOutcome
  deliveryMode?: DeliveryMode
}

const replayKey = (tenantId: string, idempotencyKey: string): string =>
  JSON.stringify([tenantId, idempotencyKey])

const chargeLookupKey = (chargeId: string): string => `charge:${chargeId}`

interface StoredCharge {
  tenantId: string
  invoiceId: string
  chargeId: string
  amount: bigint
  currency: string
  idempotencyKey: string
  status: 'succeeded' | 'failed' | 'unknown'
  createdAtMs: number
  events: ProviderEvent[]
}

export class ProviderSim {
  private chargeCallCount = 0
  private outcomesByKey = new Map<string, ProviderOutcome>()
  private nextOutcome: ProviderOutcome | undefined
  private charges = new Map<string, StoredCharge>()
  private allEvents: ProviderEvent[] = []
  private clock: Clock
  private webhookSecret: string
  private defaultOutcome: ProviderOutcome
  private deliveryMode: DeliveryMode

  constructor(options: ProviderSimOptions) {
    this.clock = options.clock
    this.webhookSecret = options.webhookSecret
    this.defaultOutcome = options.defaultOutcome ?? 'success'
    this.deliveryMode = options.deliveryMode ?? 'normal'
  }

  getChargeCallCount(): number {
    return this.chargeCallCount
  }

  setOutcomeForKey(key: string, outcome: ProviderOutcome) {
    this.outcomesByKey.set(key, outcome)
  }

  setNextOutcome(outcome: ProviderOutcome) {
    this.nextOutcome = outcome
  }

  async charge(params: {
    tenantId: string
    invoiceId: string
    amount: bigint
    currency: string
    idempotencyKey: string
  }): Promise<ChargeResult> {
    if (params.amount <= 0n) {
      throw new Error('Charge amount must be positive')
    }

    this.chargeCallCount++

    const existing = this.charges.get(replayKey(params.tenantId, params.idempotencyKey))
    if (existing) {
      if (existing.status === 'succeeded') {
        return {
          status: 'success',
          chargeId: existing.chargeId,
          amount: existing.amount,
          currency: existing.currency,
        }
      }
      if (existing.status === 'failed') {
        return { status: 'failed', chargeId: existing.chargeId, declineCode: 'card_declined' }
      }
      return { status: 'unknown', clientRef: params.idempotencyKey, reason: 'provider_timeout' }
    }

    const outcome = this.nextOutcome ?? this.outcomesByKey.get(params.idempotencyKey) ?? this.defaultOutcome
    this.nextOutcome = undefined

    const chargeId = `ch_${Math.random().toString(36).substring(2, 10)}`
    const nowMs = this.clock.nowInstant()
    const occurredAtIso = timestampToDate(nowMs).toISOString()

    const stored: StoredCharge = {
      tenantId: params.tenantId,
      invoiceId: params.invoiceId,
      chargeId,
      amount: params.amount,
      currency: params.currency,
      idempotencyKey: params.idempotencyKey,
      status: outcome === 'decline'
        ? 'failed'
        : outcome === 'delayed'
          ? 'unknown'
          : 'succeeded',
      createdAtMs: nowMs,
      events: [],
    }

    if (outcome === 'success') {
      const event: ProviderEvent = {
        eventId: `evt_${Math.random().toString(36).substring(2, 10)}`,
        eventType: 'charge.succeeded',
        tenantId: params.tenantId,
        invoiceId: params.invoiceId,
        providerChargeId: chargeId,
        amount: params.amount.toString(),
        currency: params.currency,
        occurredAt: occurredAtIso,
        data: { idempotencyKey: params.idempotencyKey, chargeId },
      }
      stored.events.push(event)
      this.allEvents.push(event)
    }
    else if (outcome === 'decline') {
      const event: ProviderEvent = {
        eventId: `evt_${Math.random().toString(36).substring(2, 10)}`,
        eventType: 'charge.failed',
        tenantId: params.tenantId,
        invoiceId: params.invoiceId,
        providerChargeId: chargeId,
        amount: params.amount.toString(),
        currency: params.currency,
        occurredAt: occurredAtIso,
        data: { idempotencyKey: params.idempotencyKey, declineCode: 'card_declined' },
      }
      stored.events.push(event)
      this.allEvents.push(event)
    }
    else if (outcome === 'delayed') {
      const event: ProviderEvent = {
        eventId: `evt_${Math.random().toString(36).substring(2, 10)}`,
        eventType: 'charge.pending',
        tenantId: params.tenantId,
        invoiceId: params.invoiceId,
        providerChargeId: chargeId,
        amount: params.amount.toString(),
        currency: params.currency,
        occurredAt: occurredAtIso,
        data: { idempotencyKey: params.idempotencyKey },
      }
      stored.events.push(event)
      this.allEvents.push(event)
    }

    this.charges.set(replayKey(params.tenantId, params.idempotencyKey), stored)
    this.charges.set(chargeLookupKey(chargeId), stored)

    if (stored.status === 'succeeded') {
      return {
        status: 'success',
        chargeId,
        amount: params.amount,
        currency: params.currency,
      }
    }
    else if (stored.status === 'failed') {
      return { status: 'failed', chargeId, declineCode: 'card_declined' }
    }
    else {
      return { status: 'unknown', clientRef: params.idempotencyKey, reason: 'provider_timeout' }
    }
  }

  async resolveDelayed(tenantId: string, idempotencyKey: string, resolution: 'success' | 'decline'): Promise<void> {
    const stored = this.charges.get(replayKey(tenantId, idempotencyKey))
    if (!stored || stored.status !== 'unknown')
      return

    stored.status = resolution === 'success'
      ? 'succeeded'
      : 'failed'
    const nowMs = this.clock.nowInstant()
    const occurredAtIso = timestampToDate(nowMs).toISOString()

    const eventType = resolution === 'success'
      ? 'charge.succeeded'
      : 'charge.failed'
    const event: ProviderEvent = {
      eventId: `evt_${Math.random().toString(36).substring(2, 10)}`,
      eventType,
      tenantId: stored.tenantId,
      invoiceId: stored.invoiceId,
      providerChargeId: stored.chargeId,
      amount: stored.amount.toString(),
      currency: stored.currency,
      occurredAt: occurredAtIso,
      data: { idempotencyKey: stored.idempotencyKey, chargeId: stored.chargeId },
    }
    stored.events.push(event)
    this.allEvents.push(event)
  }

  async refund(params: {
    tenantId: string
    chargeId: string
    amount: bigint
    idempotencyKey: string
  }): Promise<RefundResult> {
    const stored = this.charges.get(chargeLookupKey(params.chargeId))
    if (!stored || stored.tenantId !== params.tenantId || stored.status !== 'succeeded') {
      throw new Error(`Charge ${params.chargeId} not found or not succeeded`)
    }
    if (params.amount <= 0n || params.amount > stored.amount) {
      throw new Error('Invalid refund amount')
    }

    const refundId = `rf_${Math.random().toString(36).substring(2, 10)}`
    const nowMs = this.clock.nowInstant()
    const occurredAtIso = timestampToDate(nowMs).toISOString()

    const event: ProviderEvent = {
      eventId: `evt_${Math.random().toString(36).substring(2, 10)}`,
      eventType: 'refund.succeeded',
      tenantId: params.tenantId,
      invoiceId: stored.invoiceId,
      providerChargeId: stored.chargeId,
      amount: params.amount.toString(),
      currency: stored.currency,
      occurredAt: occurredAtIso,
      data: { refundId, chargeId: stored.chargeId, idempotencyKey: params.idempotencyKey },
    }
    stored.events.push(event)
    this.allEvents.push(event)

    return {
      status: 'success',
      refundId,
      amount: params.amount,
      currency: stored.currency,
    }
  }

  async listEvents(params?: { tenantId?: string, since?: Date }): Promise<ProviderEvent[]> {
    const nowMs = this.clock.nowInstant()
    for (const stored of new Set(this.charges.values())) {
      if (stored.status === 'unknown' && nowMs - stored.createdAtMs > 500) {
        await this.resolveDelayed(stored.tenantId, stored.idempotencyKey, 'success')
      }
    }

    let results = this.allEvents
    if (params?.tenantId) {
      results = results.filter(e => e.tenantId === params.tenantId)
    }
    if (params?.since) {
      const sinceTime = params.since.getTime()
      results = results.filter(e => Date.parse(e.occurredAt) >= sinceTime)
    }
    return results
  }

  buildWebhookDeliveries(events: ProviderEvent[] = this.allEvents): Array<{ rawBody: string, signature: string }> {
    const deliveries: Array<{ rawBody: string, signature: string }> = []

    for (const ev of events) {
      if (this.deliveryMode === 'dropped') {
        continue
      }
      const rawBody = JSON.stringify(ev)
      const signature = signWebhookPayload(rawBody, this.webhookSecret)

      if (this.deliveryMode === 'normal') {
        deliveries.push({ rawBody, signature })
      }
      else if (this.deliveryMode === 'duplicate') {
        deliveries.push({ rawBody, signature })
        deliveries.push({ rawBody, signature })
      }
      else if (this.deliveryMode === 'out_of_order') {
        deliveries.push({ rawBody, signature })
      }
    }

    if (this.deliveryMode === 'out_of_order' && deliveries.length > 1) {
      deliveries.reverse()
    }

    return deliveries
  }
}
