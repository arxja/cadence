import type { Clock } from '@cadence/domain'
import type { DeliveryMode } from '../src/outcomes'
import { timestampToDate } from '@cadence/domain'
import { describe, expect, it } from 'vitest'
import { signWebhookPayload, verifyWebhookSignature } from '../src/outcomes'
import { ProviderSim } from '../src/provider'

class MutableClock implements Clock {
  private current: number

  constructor(initialMs: number) {
    this.current = initialMs
  }

  now(): Date {
    return timestampToDate(this.current)
  }

  nowInstant(): number {
    return this.current
  }

  advance(ms: number) {
    this.current += ms
  }
}

describe('providerSim', () => {
  const secret = 'sec_123'
  const baseTime = Date.parse('2026-01-01T00:00:00Z')

  it('handles success charges and builds signed webhooks', async () => {
    const clock = new MutableClock(baseTime)
    const provider = new ProviderSim({ clock, webhookSecret: secret, defaultOutcome: 'success' })

    const res = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_1',
      amount: 1000n,
      currency: 'USD',
      idempotencyKey: 'idem_1',
    })

    expect(res.status).toEqual('success')
    expect(res.chargeId).toBeTruthy()
    expect(provider.getChargeCallCount()).toEqual(1)

    const events = await provider.listEvents()
    expect(events.length).toEqual(1)
    expect(events[0]?.eventType).toEqual('charge.succeeded')

    const deliveries = provider.buildWebhookDeliveries()
    expect(deliveries.length).toEqual(1)
    expect(verifyWebhookSignature(deliveries[0]!.rawBody, deliveries[0]!.signature, secret)).toBe(true)
    expect(verifyWebhookSignature(deliveries[0]!.rawBody, deliveries[0]!.signature, 'wrong_sec')).toBe(false)
  })

  it('isolates charge replay by tenant and idempotency key', async () => {
    const clock = new MutableClock(baseTime)
    const provider = new ProviderSim({ clock, webhookSecret: secret, defaultOutcome: 'success' })

    const tenantOne = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_1',
      amount: 1000n,
      currency: 'USD',
      idempotencyKey: 'shared_key',
    })
    const tenantTwo = await provider.charge({
      tenantId: 'tenant_2',
      invoiceId: 'inv_2',
      amount: 2000n,
      currency: 'USD',
      idempotencyKey: 'shared_key',
    })

    expect(tenantOne.status).toEqual('success')
    expect(tenantTwo.status).toEqual('success')
    expect(tenantOne.chargeId).not.toEqual(tenantTwo.chargeId)
    expect(provider.getChargeCallCount()).toEqual(2)

    const replayOne = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_1',
      amount: 1000n,
      currency: 'USD',
      idempotencyKey: 'shared_key',
    })
    expect(replayOne.chargeId).toEqual(tenantOne.chargeId)
  })

  it('handles decline outcome and emits charge.failed', async () => {
    const clock = new MutableClock(baseTime)
    const provider = new ProviderSim({ clock, webhookSecret: secret, defaultOutcome: 'decline' })

    const res = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_1',
      amount: 1000n,
      currency: 'USD',
      idempotencyKey: 'idem_decline',
    })

    expect(res.status).toEqual('failed')
    expect(res.declineCode).toEqual('card_declined')
    expect(provider.getChargeCallCount()).toEqual(1)

    const events = await provider.listEvents()
    expect(events.length).toEqual(1)
    expect(events[0]?.eventType).toEqual('charge.failed')
  })

  it('handles delayed outcome and resolves it via listEvents or resolveDelayed', async () => {
    const clock = new MutableClock(baseTime)
    const provider = new ProviderSim({ clock, webhookSecret: secret, defaultOutcome: 'delayed' })

    const res = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_1',
      amount: 1000n,
      currency: 'USD',
      idempotencyKey: 'idem_delayed',
    })

    expect(res.status).toEqual('unknown')
    expect(res.reason).toEqual('provider_timeout')
    expect(provider.getChargeCallCount()).toEqual(1)

    const pendingEvents = await provider.listEvents()
    expect(pendingEvents.length).toEqual(1)
    expect(pendingEvents[0]?.eventType).toEqual('charge.pending')

    clock.advance(1000)
    const resolvedEvents = await provider.listEvents()
    expect(resolvedEvents.length).toEqual(2)
    expect(resolvedEvents[1]?.eventType).toEqual('charge.succeeded')

    const delayedDecline = await provider.charge({
      tenantId: 'tenant_1',
      invoiceId: 'inv_2',
      amount: 2000n,
      currency: 'USD',
      idempotencyKey: 'idem_delayed_2',
    })
    expect(delayedDecline.status).toEqual('unknown')
    await provider.resolveDelayed('tenant_1', 'idem_delayed_2', 'decline')
    const afterDecline = await provider.listEvents({ tenantId: 'tenant_1' })
    expect(afterDecline[afterDecline.length - 1]?.eventType).toEqual('charge.failed')
  })

  it('builds normal, duplicate, out_of_order, and dropped deliveries', async () => {
    async function createProvider(deliveryMode: DeliveryMode) {
      const clock = new MutableClock(baseTime)
      const provider = new ProviderSim({
        clock,
        webhookSecret: secret,
        defaultOutcome: 'success',
        deliveryMode,
      })
      const charge = await provider.charge({
        tenantId: 'tenant_1',
        invoiceId: 'inv_1',
        amount: 1000n,
        currency: 'USD',
        idempotencyKey: `idem_${deliveryMode}`,
      })
      await provider.refund({
        tenantId: 'tenant_1',
        chargeId: charge.chargeId!,
        amount: 1000n,
        idempotencyKey: `refund_${deliveryMode}`,
      })
      return provider
    }

    const normal = (await createProvider('normal')).buildWebhookDeliveries()
    expect(normal.map(d => JSON.parse(d.rawBody).eventType)).toEqual([
      'charge.succeeded',
      'refund.succeeded',
    ])

    const duplicate = (await createProvider('duplicate')).buildWebhookDeliveries()
    expect(duplicate.length).toEqual(4)

    const outOfOrder = (await createProvider('out_of_order')).buildWebhookDeliveries()
    expect(outOfOrder.map(d => JSON.parse(d.rawBody).eventType)).toEqual([
      'refund.succeeded',
      'charge.succeeded',
    ])

    const dropped = (await createProvider('dropped')).buildWebhookDeliveries()
    expect(dropped.length).toEqual(0)
  })

  it('signs and verifies raw bodies with HMAC SHA256', () => {
    const rawBody = JSON.stringify({ eventId: 'evt_1', amount: '1000' })
    const signature = signWebhookPayload(rawBody, secret)

    expect(signature.startsWith('sha256=')).toBe(true)
    expect(verifyWebhookSignature(rawBody, signature, secret)).toBe(true)
    expect(verifyWebhookSignature(`${rawBody} `, signature, secret)).toBe(false)
    expect(verifyWebhookSignature(rawBody, signature, 'other_secret')).toBe(false)
    expect(verifyWebhookSignature(rawBody, undefined, secret)).toBe(false)
  })
})
