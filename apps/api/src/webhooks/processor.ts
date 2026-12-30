import type { Clock, DerivedPaymentState, PaymentEvent } from '@cadence/domain'
import { withTenant } from '@cadence/db'
import { invoices, paymentEvents, paymentRefunds, payments, webhookInbox } from '@cadence/db/src/schema'
import { derivePaymentState, timestampToDate } from '@cadence/domain'
import { payInvoiceTransaction, recordRefundTransaction } from '@cadence/ledger'
import { and, eq, lte, or } from 'drizzle-orm'
import { parseIsoDate } from '../lib/time'

interface ProcessorDeps {
  clock: Clock
}

interface TenantProcessorDeps extends ProcessorDeps {
  tenantId: string
}

async function findPaymentForEvent(
  tx: any,
  tenantId: string,
  providerChargeId: string | undefined,
  invoiceId: string,
) {
  if (providerChargeId) {
    const [byChargeId] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.providerChargeId, providerChargeId)))
    if (byChargeId) {
      return byChargeId
    }
  }

  const [byInvoice] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.tenantId, tenantId), eq(payments.invoiceId, invoiceId)))
  return byInvoice ?? null
}

async function loadInvoiceEvents(tx: any, tenantId: string, invoiceId: string): Promise<PaymentEvent[]> {
  const rows = await tx
    .select()
    .from(paymentEvents)
    .where(and(eq(paymentEvents.tenantId, tenantId), eq(paymentEvents.invoiceId, invoiceId)))

  return rows.map((row: any) => ({
    eventId: row.eventId,
    eventType: row.eventType,
    paymentId: row.paymentId ?? undefined,
    providerChargeId: row.providerChargeId ?? undefined,
    invoiceId: row.invoiceId,
    amount: BigInt(row.amount),
    currency: row.currency,
    occurredAt: row.occurredAt instanceof Date
      ? row.occurredAt
      : parseIsoDate(String(row.occurredAt)),
  }))
}

async function applyChargeSettlement(params: {
  tx: any
  tenantId: string
  invoiceId: string
  providerChargeId: string | undefined
  payment: any
  derived: DerivedPaymentState
  clock: Clock
}) {
  const { tx, tenantId, invoiceId, providerChargeId, payment, derived, clock } = params

  if (derived.status === 'failed' && (payment.status === 'pending' || payment.status === 'unknown')) {
    await tx
      .update(payments)
      .set({
        status: 'failed',
        updatedAt: clock.now(),
      })
      .where(and(eq(payments.id, payment.id), eq(payments.tenantId, tenantId)))
    return
  }

  const chargeSucceeded = derived.status === 'succeeded' || derived.status === 'refunded'
  if (!chargeSucceeded || payment.status === 'succeeded' || payment.status === 'refunded') {
    return
  }

  await tx
    .update(payments)
    .set({
      status: 'succeeded',
      providerChargeId: providerChargeId ?? payment.providerChargeId,
      updatedAt: clock.now(),
    })
    .where(and(eq(payments.id, payment.id), eq(payments.tenantId, tenantId)))

  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

  if (invoice && invoice.status === 'open') {
    const paidAmount = derived.chargedAmount > 0n
      ? derived.chargedAmount
      : payment.amount
    await payInvoiceTransaction(tenantId, invoiceId, paidAmount, undefined, clock, tx)
  }
}

async function applyRefundSettlements(params: {
  tx: any
  tenantId: string
  invoiceId: string
  payment: any
  derived: DerivedPaymentState
  clock: Clock
}) {
  const { tx, tenantId, invoiceId, payment, derived, clock } = params

  for (const refundEventId of derived.appliedRefundEventIds) {
    const [eventRow] = await tx
      .select()
      .from(paymentEvents)
      .where(and(eq(paymentEvents.tenantId, tenantId), eq(paymentEvents.eventId, refundEventId)))

    if (!eventRow) {
      continue
    }

    const [existingRefund] = await tx
      .select()
      .from(paymentRefunds)
      .where(and(eq(paymentRefunds.tenantId, tenantId), eq(paymentRefunds.sourceEventId, refundEventId)))

    if (existingRefund) {
      continue
    }

    const eventPayload = eventRow.payload as any
    const [refundRecord] = await tx.insert(paymentRefunds).values({
      tenantId,
      paymentId: payment.id,
      invoiceId,
      providerRefundId: eventPayload?.data?.refundId ?? null,
      sourceEventId: refundEventId,
      amount: BigInt(eventRow.amount),
      currency: eventRow.currency,
    }).returning({ id: paymentRefunds.id })

    const ledgerTxId = await recordRefundTransaction(
      tenantId,
      invoiceId,
      BigInt(eventRow.amount),
      `Webhook refund ${refundEventId}`,
      undefined,
      clock,
      tx,
    )

    await tx
      .update(paymentRefunds)
      .set({ ledgerTransactionId: ledgerTxId })
      .where(and(eq(paymentRefunds.id, refundRecord.id), eq(paymentRefunds.tenantId, tenantId)))
  }

  if (derived.status === 'refunded' && payment.status !== 'refunded') {
    await tx
      .update(payments)
      .set({
        status: 'refunded',
        updatedAt: clock.now(),
      })
      .where(and(eq(payments.id, payment.id), eq(payments.tenantId, tenantId)))
  }
}

export async function settleInboxItem(
  tx: any,
  tenantId: string,
  inboxId: string,
  deps: ProcessorDeps,
): Promise<boolean> {
  const { clock } = deps

  const [item] = await tx
    .select()
    .from(webhookInbox)
    .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

  if (!item || item.status === 'processed') {
    return false
  }

  const payload = item.payload as any
  if (!payload) {
    throw new Error('Webhook payload missing')
  }

  const eventId = payload.eventId ?? item.eventId
  const eventType = payload.eventType ?? item.eventType
  const invoiceId = payload.invoiceId ?? payload.data?.invoiceId
  const amount = BigInt(payload.amount ?? payload.data?.amount ?? 0)
  const currency = payload.currency ?? payload.data?.currency ?? 'USD'
  const providerChargeId = payload.providerChargeId ?? payload.data?.chargeId
  const occurredAt = payload.occurredAt
    ? parseIsoDate(payload.occurredAt)
    : (item.occurredAt ?? clock.now())

  if (!invoiceId) {
    throw new Error('Webhook payload missing invoiceId')
  }

  const payment = await findPaymentForEvent(tx, tenantId, providerChargeId, invoiceId)

  await tx.insert(paymentEvents).values({
    tenantId,
    paymentId: payment?.id ?? null,
    invoiceId,
    eventId,
    eventType,
    providerChargeId: providerChargeId ?? null,
    amount,
    currency,
    occurredAt,
    payload,
  }).onConflictDoNothing()

  const domainEvents = await loadInvoiceEvents(tx, tenantId, invoiceId)
  const derived = derivePaymentState(domainEvents)

  if (payment) {
    await applyChargeSettlement({
      tx,
      tenantId,
      invoiceId,
      providerChargeId,
      payment,
      derived,
      clock,
    })

    await applyRefundSettlements({
      tx,
      tenantId,
      invoiceId,
      payment,
      derived,
      clock,
    })
  }

  await tx
    .update(webhookInbox)
    .set({
      status: 'processed',
      processedAt: clock.now(),
      lastError: null,
    })
    .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

  return true
}

export async function processWebhookInboxItem(
  inboxId: string,
  deps: TenantProcessorDeps,
): Promise<void> {
  const { clock, tenantId } = deps

  try {
    await withTenant(tenantId, async (tx: any) => {
      await settleInboxItem(tx, tenantId, inboxId, { clock })
    })
  }
  catch (err: any) {
    await withTenant(tenantId, async (tx: any) => {
      const [item] = await tx
        .select()
        .from(webhookInbox)
        .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

      if (!item) {
        return
      }

      const attempts = (item.attempts ?? 0) + 1
      const nextRetryAt = timestampToDate(clock.nowInstant() + 1000 * (2 ** attempts))

      await tx
        .update(webhookInbox)
        .set({
          status: 'failed',
          attempts,
          nextRetryAt,
          lastError: err.message,
        })
        .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))
    })
    throw err
  }
}

export async function drainPendingWebhooks(
  tenantId: string,
  deps: ProcessorDeps,
): Promise<number> {
  const { clock } = deps

  const pendingIds: string[] = await withTenant(tenantId, async (tx: any) => {
    const rows = await tx
      .select({ id: webhookInbox.id })
      .from(webhookInbox)
      .where(and(
        eq(webhookInbox.tenantId, tenantId),
        or(
          eq(webhookInbox.status, 'pending'),
          and(eq(webhookInbox.status, 'failed'), lte(webhookInbox.nextRetryAt, clock.now())),
        ),
      ))
    return rows.map((row: any) => row.id as string)
  })

  let processed = 0
  for (const inboxId of pendingIds) {
    await processWebhookInboxItem(inboxId, { clock, tenantId })
    processed++
  }
  return processed
}
