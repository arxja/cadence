import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { customers, invoices, ledgerAccounts, payments, tenants } from '@cadence/db/src/schema'
import { finalizeInvoiceTransaction } from '@cadence/ledger'
import { ProviderSim } from '@cadence/provider-sim'
import { TestClock } from '@cadence/testkit'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

describe('invariant I4: Idempotent Charging & Idempotency-Key Semantics', () => {
  async function setupTenantAndInvoice(tId: string) {
    await db.insert(tenants).values({ id: tId, name: 'Idempotency Tenant' }).onConflictDoNothing()
    await withTenant(tId, async (tx: any) => {
      const { STANDARD_ACCOUNTS } = await import('@cadence/ledger/src/chart-of-accounts')
      for (const acc of Object.values(STANDARD_ACCOUNTS)) {
        await tx.insert(ledgerAccounts).values({
          tenantId: tId,
          code: acc.code,
          name: acc.name,
          type: acc.type,
        }).onConflictDoNothing()
      }

      const [customer] = await tx.insert(customers).values({
        tenantId: tId,
        email: 'idem@customer.com',
        name: 'Idem Customer',
      }).returning({ id: customers.id })

      const [inv] = await tx.insert(invoices).values({
        tenantId: tId,
        customerId: customer.id,
        currency: 'USD',
        amountDue: 5000n,
        status: 'draft',
      }).returning({ id: invoices.id })

      await finalizeInvoiceTransaction(tId, inv.id, undefined, undefined, tx)
      return inv.id
    })
  }

  it('serializes 20 parallel requests with the same key, invoking provider once', async () => {
    const tId = randomUUID()
    await setupTenantAndInvoice(tId)

    const [inv] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.tenantId, tId))
    })

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const provider = new ProviderSim({ clock, webhookSecret: 'sec_123', defaultOutcome: 'success' })
    const app = createApp({ clock, provider, webhookSecret: 'sec_123' })

    const idempotencyKey = 'key_parallel_20'
    const headers = {
      'content-type': 'application/json',
      'x-tenant-id': tId,
      'idempotency-key': idempotencyKey,
    }
    const payload = JSON.stringify({ amount: '5000', currency: 'USD' })

    const promises = Array.from({ length: 20 }, () =>
      app.request(`/v1/invoices/${inv.id}/charge`, {
        method: 'POST',
        headers,
        body: payload,
      }))

    const responses = await Promise.all(promises)

    expect(provider.getChargeCallCount()).toEqual(1)

    const statuses = responses.map(r => r.status)
    for (const st of statuses) {
      expect(st).toEqual(200)
    }

    const bodies = await Promise.all(responses.map(r => r.json()))
    const firstBody = bodies[0]
    for (const b of bodies) {
      expect(b).toEqual(firstBody)
    }

    const pays = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(pays.length).toEqual(1)
  }, 30000)

  it('returns 409 when idempotency key is reused with different payload', async () => {
    const tId = randomUUID()
    await setupTenantAndInvoice(tId)

    const [inv] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.tenantId, tId))
    })

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const provider = new ProviderSim({ clock, webhookSecret: 'sec_123', defaultOutcome: 'success' })
    const app = createApp({ clock, provider, webhookSecret: 'sec_123' })

    const idempotencyKey = 'key_reuse'
    const headers = {
      'content-type': 'application/json',
      'x-tenant-id': tId,
      'idempotency-key': idempotencyKey,
    }

    const res1 = await app.request(`/v1/invoices/${inv.id}/charge`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount: '5000', currency: 'USD' }),
    })
    expect(res1.status).toEqual(200)

    const res2 = await app.request(`/v1/invoices/${inv.id}/charge`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount: '4000', currency: 'USD' }),
    })
    expect(res2.status).toEqual(409)
    const errBody = await res2.json()
    expect(errBody.error).toEqual('idempotency_key_reuse')
  }, 20000)

  it('replays stored response at 23h59m and executes fresh after 24h expiry on a new invoice', async () => {
    const tId = randomUUID()
    await setupTenantAndInvoice(tId)

    const [inv] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.tenantId, tId))
    })

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const provider = new ProviderSim({ clock, webhookSecret: 'sec_123', defaultOutcome: 'success' })
    const app = createApp({ clock, provider, webhookSecret: 'sec_123' })

    const idempotencyKey = 'key_24h_retention'
    const headers = {
      'content-type': 'application/json',
      'x-tenant-id': tId,
      'idempotency-key': idempotencyKey,
    }
    const payload = JSON.stringify({ amount: '5000', currency: 'USD' })

    const firstRes = await app.request(`/v1/invoices/${inv.id}/charge`, {
      method: 'POST',
      headers,
      body: payload,
    })
    expect(firstRes.status).toEqual(200)
    const firstBody = await firstRes.json()
    expect(provider.getChargeCallCount()).toEqual(1)

    clock.advance(23 * 60 * 60 * 1000 + 59 * 60 * 1000)

    const replayRes = await app.request(`/v1/invoices/${inv.id}/charge`, {
      method: 'POST',
      headers,
      body: payload,
    })
    expect(replayRes.status).toEqual(200)
    expect(await replayRes.json()).toEqual(firstBody)
    expect(provider.getChargeCallCount()).toEqual(1)

    const paysBefore = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(paysBefore.length).toEqual(1)

    clock.advance(2 * 60 * 1000)

    const secondInvoiceId = await withTenant(tId, async (tx: any) => {
      const [customer] = await tx
        .select()
        .from(customers)
        .where(eq(customers.tenantId, tId))
        .limit(1)
      if (!customer) {
        throw new Error('Customer missing')
      }
      const [newInv] = await tx.insert(invoices).values({
        tenantId: tId,
        customerId: customer.id,
        currency: 'USD',
        amountDue: 5000n,
        status: 'draft',
      }).returning({ id: invoices.id })
      await finalizeInvoiceTransaction(tId, newInv.id, undefined, undefined, tx)
      return newInv.id
    })

    const freshRes = await app.request(`/v1/invoices/${secondInvoiceId}/charge`, {
      method: 'POST',
      headers,
      body: payload,
    })
    expect(freshRes.status).toEqual(200)
    const freshBody = await freshRes.json()
    expect(freshBody.status).toEqual('succeeded')
    expect(provider.getChargeCallCount()).toEqual(2)

    const paysAfter = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(paysAfter.length).toEqual(2)

    const [secondInvoice] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.id, secondInvoiceId))
    })
    expect(secondInvoice?.status).toEqual('paid')
  }, 30000)
})
