import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { customers, invoices, ledgerAccounts, paymentEvents, paymentRefunds, payments, tenants } from '@cadence/db/src/schema'
import { finalizeInvoiceTransaction, getAccountBalance, STANDARD_ACCOUNTS } from '@cadence/ledger'
import { ProviderSim } from '@cadence/provider-sim'
import { TestClock } from '@cadence/testkit'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { drainPendingWebhooks } from '../src/webhooks/processor'

describe('invariant I5 & Webhook Replay / Shuffling Integration', () => {
  async function setupTenantAndInvoice(tId: string) {
    await db.insert(tenants).values({ id: tId, name: 'Webhook Replay Tenant' }).onConflictDoNothing()
    return await withTenant(tId, async (tx: any) => {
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
        email: 'webhook@customer.com',
        name: 'Webhook Customer',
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

  async function getAccountId(tenantId: string, code: string): Promise<string> {
    const [account] = await withTenant(tenantId, async (tx: any) => {
      return await tx
        .select()
        .from(ledgerAccounts)
        .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.code, code)))
    })
    if (!account) {
      throw new Error(`Missing account ${code}`)
    }
    return account.id
  }

  async function getBalances(tenantId: string) {
    const cashId = await getAccountId(tenantId, STANDARD_ACCOUNTS.CASH.code)
    const arId = await getAccountId(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code)
    const revenueId = await getAccountId(tenantId, STANDARD_ACCOUNTS.REVENUE.code)
    return {
      cash: await getAccountBalance(tenantId, cashId),
      accountsReceivable: await getAccountBalance(tenantId, arId),
      revenue: await getAccountBalance(tenantId, revenueId),
    }
  }

  it('handles shuffled, out-of-order, and duplicate webhook deliveries without corrupting state', async () => {
    for (let run = 0; run < 3; run++) {
      const tId = randomUUID()
      const invoiceId = await setupTenantAndInvoice(tId)

      const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
      const secret = 'webhook_sec_abc'
      const provider = new ProviderSim({ clock, webhookSecret: secret, deliveryMode: 'out_of_order' })
      const app = createApp({ clock, provider, webhookSecret: secret })

      const chargeRes = await app.request(`/v1/invoices/${invoiceId}/charge`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tenant-id': tId,
          'idempotency-key': 'idem_charge_1',
        },
        body: JSON.stringify({ amount: '5000', currency: 'USD' }),
      })
      expect(chargeRes.status).toEqual(200)
      const chargeBody = await chargeRes.json()
      expect(provider.getChargeCallCount()).toEqual(1)

      await provider.refund({
        tenantId: tId,
        chargeId: chargeBody.chargeId,
        amount: 5000n,
        idempotencyKey: 'idem_refund_1',
      })

      const deliveries = provider.buildWebhookDeliveries()
      expect(deliveries.length).toEqual(2)
      const allDeliveries = [
        ...deliveries,
        ...deliveries,
        ...deliveries,
      ]
      allDeliveries.reverse()
      if (run === 1) {
        const first = allDeliveries.shift()
        if (first) {
          allDeliveries.push(first)
        }
      }
      else if (run === 2) {
        allDeliveries.sort((a, b) => a.rawBody.localeCompare(b.rawBody))
      }

      for (const delivery of allDeliveries) {
        const res = await app.request('/webhooks/provider', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-provider-signature': delivery.signature,
          },
          body: delivery.rawBody,
        })
        expect(res.status).toEqual(200)
      }

      await drainPendingWebhooks(tId, { clock })

      const [payment] = await withTenant(tId, async (tx: any) => {
        return await tx.select().from(payments).where(eq(payments.tenantId, tId))
      })
      expect(payment?.status).toEqual('refunded')

      const [invoice] = await withTenant(tId, async (tx: any) => {
        return await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
      })
      expect(invoice?.status).toEqual('paid')

      const eventRows = await withTenant(tId, async (tx: any) => {
        return await tx.select().from(paymentEvents).where(eq(paymentEvents.tenantId, tId))
      })
      expect(eventRows.length).toEqual(2)

      const refundRows = await withTenant(tId, async (tx: any) => {
        return await tx.select().from(paymentRefunds).where(eq(paymentRefunds.tenantId, tId))
      })
      expect(refundRows.length).toEqual(1)

      expect(await getBalances(tId)).toEqual({
        cash: 0n,
        accountsReceivable: 0n,
        revenue: 0n,
      })
    }
  }, 60000)

  it('settles charge.failed webhooks idempotently without posting payment ledger entries', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const secret = 'webhook_sec_abc'
    const provider = new ProviderSim({ clock, webhookSecret: secret, defaultOutcome: 'decline' })
    const app = createApp({ clock, provider, webhookSecret: secret })

    const chargeRes = await app.request(`/v1/invoices/${invoiceId}/charge`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tId,
        'idempotency-key': 'idem_decline_1',
      },
      body: JSON.stringify({ amount: '5000', currency: 'USD' }),
    })
    expect(chargeRes.status).toEqual(402)

    const deliveries = provider.buildWebhookDeliveries()
    expect(deliveries.length).toEqual(1)
    const duplicated = [
      ...deliveries,
      ...deliveries,
      ...deliveries,
    ].reverse()

    for (const delivery of duplicated) {
      const res = await app.request('/webhooks/provider', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provider-signature': delivery.signature,
        },
        body: delivery.rawBody,
      })
      expect(res.status).toEqual(200)
    }

    await drainPendingWebhooks(tId, { clock })

    const [payment] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(payment?.status).toEqual('failed')

    const [invoice] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
    })
    expect(invoice?.status).toEqual('open')

    expect(await getBalances(tId)).toEqual({
      cash: 0n,
      accountsReceivable: 5000n,
      revenue: -5000n,
    })
  }, 30000)
})
