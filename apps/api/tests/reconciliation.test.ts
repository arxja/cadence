import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { customers, invoices, ledgerAccounts, paymentRefunds, payments, reconciliationRuns, tenants } from '@cadence/db/src/schema'
import { finalizeInvoiceTransaction, getAccountBalance, STANDARD_ACCOUNTS } from '@cadence/ledger'
import { ProviderSim } from '@cadence/provider-sim'
import { TestClock } from '@cadence/testkit'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { runReconciliation } from '../src/jobs/reconcile'
import { chargeInvoice } from '../src/services/charge'
import { drainPendingWebhooks } from '../src/webhooks/processor'

describe('reconciliation & Drills 2 & 4 Integration', () => {
  async function setupTenantAndInvoice(tId: string) {
    await db.insert(tenants).values({ id: tId, name: 'Recon Tenant' }).onConflictDoNothing()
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
        email: 'recon@customer.com',
        name: 'Recon Customer',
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

  it('drill 2: recovers a dropped charge.succeeded event and applies the held refund', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const provider = new ProviderSim({ clock, webhookSecret: 'sec_recon', defaultOutcome: 'success' })
    const app = createApp({ clock, provider, webhookSecret: 'sec_recon' })

    const chargeRes = await chargeInvoice({
      tenantId: tId,
      invoiceId,
      idempotencyKey: 'idem_drill2_charge',
      amount: 5000n,
      currency: 'USD',
      clock,
      provider,
    })
    expect(chargeRes.status).toEqual(200)
    if (!('chargeId' in chargeRes.body) || !chargeRes.body.chargeId) {
      throw new Error('Expected successful charge response')
    }

    await provider.refund({
      tenantId: tId,
      chargeId: chargeRes.body.chargeId,
      amount: 5000n,
      idempotencyKey: 'idem_drill2_refund',
    })

    const allEvents = await provider.listEvents({ tenantId: tId })
    expect(allEvents.length).toEqual(2)

    // Simulate dropping charge.succeeded: deliver only refund.succeeded.
    const refundEvents = allEvents.filter(e => e.eventType === 'refund.succeeded')
    expect(refundEvents.length).toEqual(1)
    const refundDeliveries = provider.buildWebhookDeliveries(refundEvents)
    expect(refundDeliveries.length).toEqual(1)

    for (const delivery of refundDeliveries) {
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

    const [paymentBefore] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(paymentBefore?.status).toEqual('succeeded')

    const refundsBefore = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(paymentRefunds).where(eq(paymentRefunds.tenantId, tId))
    })
    expect(refundsBefore.length).toEqual(0)

    const reconRes = await runReconciliation({ tenantId: tId, clock, provider })
    expect(reconRes.eventsScanned).toEqual(2)
    expect(reconRes.paymentsReconciled).toBeGreaterThanOrEqual(1)

    const [paymentAfter] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(paymentAfter?.status).toEqual('refunded')

    const [invoiceAfter] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
    })
    expect(invoiceAfter?.status).toEqual('paid')

    const refundRows = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(paymentRefunds).where(eq(paymentRefunds.tenantId, tId))
    })
    expect(refundRows.length).toEqual(1)

    expect(await getBalances(tId)).toEqual({
      cash: 0n,
      accountsReceivable: 0n,
      revenue: 0n,
    })

    const runs = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(reconciliationRuns).where(eq(reconciliationRuns.tenantId, tId))
    })
    expect(runs.length).toEqual(1)
    expect(runs[0]?.status).toEqual('completed')
    expect(runs[0]?.eventsScanned).toEqual(2)
    expect(runs[0]?.summary).toEqual({ success: true })
  }, 30000)

  it('drill 4: handles delayed/unknown charge outcome (202), advances time, and reconciles without duplicate charge', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)

    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const provider = new ProviderSim({ clock, webhookSecret: 'sec_recon', defaultOutcome: 'delayed' })

    const res = await chargeInvoice({
      tenantId: tId,
      invoiceId,
      idempotencyKey: 'idem_delayed_1',
      amount: 5000n,
      currency: 'USD',
      clock,
      provider,
    })

    expect(res.status).toEqual(202)
    expect(provider.getChargeCallCount()).toEqual(1)

    const [payBefore] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(payBefore?.status).toEqual('unknown')

    clock.advance(1000)

    const reconRes = await runReconciliation({ tenantId: tId, clock, provider })
    expect(reconRes.eventsScanned).toBeGreaterThan(0)
    expect(reconRes.paymentsReconciled).toBeGreaterThanOrEqual(1)

    expect(provider.getChargeCallCount()).toEqual(1)

    const [payAfter] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(payments).where(eq(payments.tenantId, tId))
    })
    expect(payAfter?.status).toEqual('succeeded')

    const [invAfter] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.id, invoiceId))
    })
    expect(invAfter?.status).toEqual('paid')

    expect(await getBalances(tId)).toEqual({
      cash: 5000n,
      accountsReceivable: 0n,
      revenue: -5000n,
    })

    const runs = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(reconciliationRuns).where(eq(reconciliationRuns.tenantId, tId))
    })
    expect(runs.length).toEqual(1)
    expect(runs[0]?.status).toEqual('completed')
    expect(runs[0]?.eventsScanned).toBeGreaterThan(0)
  }, 30000)
})
