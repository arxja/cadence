import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { tenants, webhookInbox } from '@cadence/db/src/schema'
import { ProviderSim, signWebhookPayload } from '@cadence/provider-sim'
import { TestClock } from '@cadence/testkit'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

describe('webhook HTTP Ingestion & Signature Verification', () => {
  const secret = 'webhook_secret_xyz'

  it('rejects invalid signature with 401 and inserts 0 rows', async () => {
    const tId = randomUUID()
    await db.insert(tenants).values({ id: tId, name: 'Webhook Tenant' }).onConflictDoNothing()

    const clock = new TestClock()
    const provider = new ProviderSim({ clock, webhookSecret: secret })
    const app = createApp({ clock, provider, webhookSecret: secret })

    const payload = JSON.stringify({
      eventId: 'evt_1',
      eventType: 'charge.succeeded',
      tenantId: tId,
      invoiceId: randomUUID(),
      amount: '1000',
      currency: 'USD',
    })

    const res = await app.request('/webhooks/provider', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-provider-signature': 'sha256=invalidhash',
      },
      body: payload,
    })

    expect(res.status).toEqual(401)

    const inboxRows = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(webhookInbox).where(eq(webhookInbox.tenantId, tId))
    })
    expect(inboxRows.length).toEqual(0)
  })

  it('accepts valid signature and deduplicates duplicate deliveries', async () => {
    const tId = randomUUID()
    await db.insert(tenants).values({ id: tId, name: 'Webhook Tenant 2' }).onConflictDoNothing()

    const clock = new TestClock()
    const provider = new ProviderSim({ clock, webhookSecret: secret })
    const app = createApp({ clock, provider, webhookSecret: secret })

    const payload = JSON.stringify({
      eventId: 'evt_2',
      eventType: 'charge.succeeded',
      tenantId: tId,
      invoiceId: randomUUID(),
      amount: '2000',
      currency: 'USD',
    })
    const signature = signWebhookPayload(payload, secret)

    const res1 = await app.request('/webhooks/provider', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-provider-signature': signature,
      },
      body: payload,
    })
    expect(res1.status).toEqual(200)
    const body1 = await res1.json()
    expect(body1.deduplicated).toBe(false)

    const res2 = await app.request('/webhooks/provider', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-provider-signature': signature,
      },
      body: payload,
    })
    expect(res2.status).toEqual(200)
    const body2 = await res2.json()
    expect(body2.deduplicated).toBe(true)

    const inboxRows = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(webhookInbox).where(eq(webhookInbox.tenantId, tId))
    })
    expect(inboxRows.length).toEqual(1)
  })
})
