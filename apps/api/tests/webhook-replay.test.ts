import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { customers, invoices, ledgerAccounts, ledgerEntries, paymentEvents, paymentRefunds, payments, tenants, webhookInbox } from '@cadence/db/src/schema'
import { finalizeInvoiceTransaction, getAccountBalance, payInvoiceTransaction, STANDARD_ACCOUNTS } from '@cadence/ledger'
import { ProviderSim } from '@cadence/provider-sim'
import { TestClock } from '@cadence/testkit'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { drainPendingWebhooks, settleInboxItem } from '../src/webhooks/processor'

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

  it('matches a failed attempt by provider idempotency key without inheriting another payment refund', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)
    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))

    const [paymentB, paymentA] = await withTenant(tId, async (tx: any) => {
      return await tx.insert(payments).values([
        {
          tenantId: tId,
          invoiceId,
          idempotencyKey: 'provider-key-b',
          providerChargeId: 'ch_attempt_b',
          amount: 5000n,
          currency: 'USD',
          status: 'refunded',
        },
        {
          tenantId: tId,
          invoiceId,
          idempotencyKey: 'provider-key-a',
          providerChargeId: null,
          amount: 5000n,
          currency: 'USD',
          status: 'pending',
        },
      ]).returning()
    })

    await withTenant(tId, async (tx: any) => {
      await tx.insert(paymentEvents).values([
        {
          tenantId: tId,
          paymentId: paymentB.id,
          invoiceId,
          eventId: 'evt_charge_b',
          eventType: 'charge.succeeded',
          providerChargeId: 'ch_attempt_b',
          amount: 5000n,
          currency: 'USD',
          occurredAt: clock.now(),
          payload: {
            data: { idempotencyKey: 'provider-key-b' },
          },
        },
        {
          tenantId: tId,
          paymentId: paymentB.id,
          invoiceId,
          eventId: 'evt_refund_b',
          eventType: 'refund.succeeded',
          providerChargeId: 'ch_attempt_b',
          amount: 5000n,
          currency: 'USD',
          occurredAt: clock.now(),
          payload: {
            data: { idempotencyKey: 'provider-key-b' },
          },
        },
      ])
      await tx.insert(webhookInbox).values({
        tenantId: tId,
        eventId: 'evt_failure_a',
        eventType: 'charge.failed',
        payload: {
          eventId: 'evt_failure_a',
          eventType: 'charge.failed',
          invoiceId,
          providerChargeId: 'ch_attempt_a',
          amount: '5000',
          currency: 'USD',
          occurredAt: clock.now().toISOString(),
          data: { idempotencyKey: 'provider-key-a' },
        },
        rawBody: '{}',
        occurredAt: clock.now(),
        status: 'pending',
      })
    })

    const [inboxItem] = await withTenant(tId, async (tx: any) => {
      return await tx.select().from(webhookInbox)
    })
    expect(await withTenant(tId, async tx => settleInboxItem(tx, tId, inboxItem.id, { clock }))).toBe(true)

    const paymentRows = await withTenant(tId, async (tx: any) => tx.select().from(payments))
    expect(paymentRows.find((payment: any) => payment.id === paymentA.id)?.status).toBe('failed')
    expect(paymentRows.find((payment: any) => payment.id === paymentB.id)?.status).toBe('refunded')

    const [failureEvent] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(paymentEvents)
      .where(eq(paymentEvents.eventId, 'evt_failure_a')))
    expect(failureEvent.paymentId).toBe(paymentA.id)
  })

  it('leaves unmatched events retryable and does not settle a capture against a closed invoice', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)
    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))

    await withTenant(tId, async (tx: any) => {
      await tx.insert(webhookInbox).values({
        tenantId: tId,
        eventId: 'evt_unmatched',
        eventType: 'charge.succeeded',
        payload: {
          eventId: 'evt_unmatched',
          eventType: 'charge.succeeded',
          invoiceId,
          providerChargeId: 'ch_later',
          amount: '5000',
          currency: 'USD',
          data: { idempotencyKey: 'provider-key-later' },
        },
        rawBody: '{}',
        occurredAt: clock.now(),
        status: 'pending',
      })
    })

    const [unmatched] = await withTenant(tId, async (tx: any) => tx.select().from(webhookInbox))
    expect(await withTenant(tId, async tx => settleInboxItem(tx, tId, unmatched.id, { clock }))).toBe(false)
    const [stillPending] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(webhookInbox)
      .where(eq(webhookInbox.id, unmatched.id)))
    expect(stillPending.status).toBe('pending')
    expect(await withTenant(tId, async (tx: any) => tx.select().from(paymentEvents))).toHaveLength(0)

    await withTenant(tId, async (tx: any) => {
      await payInvoiceTransaction(tId, invoiceId, 5000n, undefined, clock, tx)
      await tx.insert(payments).values({
        tenantId: tId,
        invoiceId,
        idempotencyKey: 'provider-key-late-capture',
        providerChargeId: 'ch_late_capture',
        amount: 5000n,
        currency: 'USD',
        status: 'pending',
      })
      await tx.insert(webhookInbox).values({
        tenantId: tId,
        eventId: 'evt_late_capture',
        eventType: 'charge.succeeded',
        payload: {
          eventId: 'evt_late_capture',
          eventType: 'charge.succeeded',
          invoiceId,
          providerChargeId: 'ch_late_capture',
          amount: '5000',
          currency: 'USD',
          data: { idempotencyKey: 'provider-key-late-capture' },
        },
        rawBody: '{}',
        occurredAt: clock.now(),
        status: 'pending',
      })
    })

    const [lateCapture] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(webhookInbox)
      .where(eq(webhookInbox.eventId, 'evt_late_capture')))
    expect(await withTenant(tId, async tx => settleInboxItem(tx, tId, lateCapture.id, { clock }))).toBe(false)
    const [unsettledPayment] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(payments)
      .where(eq(payments.idempotencyKey, 'provider-key-late-capture')))
    const [unresolvedItem] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(webhookInbox)
      .where(eq(webhookInbox.id, lateCapture.id)))
    expect(unsettledPayment.status).toBe('pending')
    expect(unresolvedItem.status).toBe('pending')
  })

  it('serializes concurrent refund settlement and posts one refund ledger transaction', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)
    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))
    const [payment] = await withTenant(tId, async (tx: any) => {
      await payInvoiceTransaction(tId, invoiceId, 5000n, undefined, clock, tx)
      return await tx.insert(payments).values({
        tenantId: tId,
        invoiceId,
        idempotencyKey: 'provider-key-concurrent',
        providerChargeId: 'ch_concurrent',
        amount: 5000n,
        currency: 'USD',
        status: 'succeeded',
      }).returning()
    })

    const [refundInbox] = await withTenant(tId, async (tx: any) => {
      await tx.insert(paymentEvents).values({
        tenantId: tId,
        paymentId: payment.id,
        invoiceId,
        eventId: 'evt_charge_concurrent',
        eventType: 'charge.succeeded',
        providerChargeId: 'ch_concurrent',
        amount: 5000n,
        currency: 'USD',
        occurredAt: clock.now(),
        payload: {
          data: { idempotencyKey: 'provider-key-concurrent' },
        },
      })
      return await tx.insert(webhookInbox).values({
        tenantId: tId,
        eventId: 'evt_refund_concurrent',
        eventType: 'refund.succeeded',
        payload: {
          eventId: 'evt_refund_concurrent',
          eventType: 'refund.succeeded',
          invoiceId,
          providerChargeId: 'ch_concurrent',
          amount: '5000',
          currency: 'USD',
          occurredAt: clock.now().toISOString(),
          data: { idempotencyKey: 'provider-key-concurrent', refundId: 'rf_concurrent' },
        },
        rawBody: '{}',
        occurredAt: clock.now(),
        status: 'pending',
      }).returning()
    })

    const results = await Promise.all([
      withTenant(tId, async tx => settleInboxItem(tx, tId, refundInbox.id, { clock })),
      withTenant(tId, async tx => settleInboxItem(tx, tId, refundInbox.id, { clock })),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)

    const [settledPayment] = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(payments)
      .where(eq(payments.id, payment.id)))
    expect(settledPayment.status).toBe('refunded')

    const [refundRecord] = await withTenant(tId, async (tx: any) => tx.select().from(paymentRefunds))
    expect(refundRecord.paymentId).toBe(payment.id)
    expect(refundRecord.ledgerTransactionId).toBeTruthy()
    const refundEntries = await withTenant(tId, async (tx: any) => tx
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.transactionId, refundRecord.ledgerTransactionId)))
    expect(refundEntries).toHaveLength(2)
  })

  it('rejects charge webhook amounts and currencies that conflict with the payment', async () => {
    const tId = randomUUID()
    const invoiceId = await setupTenantAndInvoice(tId)
    const clock = new TestClock(new Date('2026-06-01T00:00:00Z'))

    const [payment] = await withTenant(tId, async (tx: any) =>
      tx.insert(payments).values({
        tenantId: tId,
        invoiceId,
        idempotencyKey: 'provider-key-mismatch',
        providerChargeId: 'ch_mismatch',
        amount: 5000n,
        currency: 'USD',
        status: 'pending',
      }).returning())

    await withTenant(tId, async (tx: any) => {
      await tx.insert(webhookInbox).values([
        {
          tenantId: tId,
          eventId: 'evt_amount_mismatch',
          eventType: 'charge.succeeded',
          payload: {
            eventId: 'evt_amount_mismatch',
            eventType: 'charge.succeeded',
            invoiceId,
            providerChargeId: 'ch_mismatch',
            amount: '6000',
            currency: 'USD',
            data: { idempotencyKey: 'provider-key-mismatch' },
          },
          rawBody: '{}',
          occurredAt: clock.now(),
          status: 'pending',
        },
        {
          tenantId: tId,
          eventId: 'evt_currency_mismatch',
          eventType: 'charge.succeeded',
          payload: {
            eventId: 'evt_currency_mismatch',
            eventType: 'charge.succeeded',
            invoiceId,
            providerChargeId: 'ch_mismatch',
            amount: '5000',
            currency: 'EUR',
            data: { idempotencyKey: 'provider-key-mismatch' },
          },
          rawBody: '{}',
          occurredAt: clock.now(),
          status: 'pending',
        },
      ])
    })

    const inboxRows = await withTenant(tId, async tx =>
      tx.select().from(webhookInbox).where(eq(webhookInbox.tenantId, tId)))

    for (const inbox of inboxRows) {
      expect(await withTenant(tId, tx => settleInboxItem(tx, tId, inbox.id, { clock }))).toBe(false)
    }

    const [unchangedPayment] = await withTenant(tId, async tx =>
      tx.select().from(payments).where(eq(payments.id, payment.id)))
    expect(unchangedPayment.status).toBe('pending')
    expect(await withTenant(tId, tx => tx.select().from(paymentEvents))).toHaveLength(0)
  })
})
