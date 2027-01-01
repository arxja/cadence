import type { Clock, DerivedPaymentState, PaymentEvent } from '@cadence/domain'
import type { WebhookEventType, WebhookPayload } from './schema'
import { withTenant } from '@cadence/db'
import { invoices, paymentEvents, paymentRefunds, payments, webhookInbox } from '@cadence/db/src/schema'
import { derivePaymentState, timestampToDate } from '@cadence/domain'
import { payInvoiceTransaction, recordRefundTransaction } from '@cadence/ledger'
import { and, eq, lte, or, sql } from 'drizzle-orm'
import { errorMessage } from '../lib/errors'
import { parseIsoDate } from '../lib/time'
import { webhookEventTypeSchema, webhookPayloadSchema } from './schema'

interface ProcessorDeps {
  clock: Clock
}

interface TenantProcessorDeps extends ProcessorDeps {
  tenantId: string
}

type InvoiceRow = typeof invoices.$inferSelect
type PaymentRow = typeof payments.$inferSelect
type PaymentEventRow = typeof paymentEvents.$inferSelect
type WebhookInboxRow = typeof webhookInbox.$inferSelect

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0
    ? value
    : undefined
}

function payloadAmount(value: unknown): bigint {
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    return BigInt(value)
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value)
  }
  throw new Error('Webhook amount must be an integer string or safe integer')
}

async function findPaymentForEvent(
  tx: any,
  tenantId: string,
  providerIdempotencyKey: string | undefined,
  providerChargeId: string | undefined,
  invoiceId: string,
): Promise<PaymentRow | null> {
  let byIdempotencyKey: PaymentRow | undefined
  if (providerIdempotencyKey) {
    [byIdempotencyKey] = await tx
      .select()
      .from(payments)
      .where(and(
        eq(payments.tenantId, tenantId),
        eq(payments.invoiceId, invoiceId),
        eq(payments.idempotencyKey, providerIdempotencyKey),
      ))
  }

  let byChargeId: PaymentRow | undefined
  if (providerChargeId) {
    [byChargeId] = await tx
      .select()
      .from(payments)
      .where(and(
        eq(payments.tenantId, tenantId),
        eq(payments.invoiceId, invoiceId),
        eq(payments.providerChargeId, providerChargeId),
      ))
  }

  if (byIdempotencyKey && byChargeId && byIdempotencyKey.id !== byChargeId.id) {
    return null
  }

  if (providerIdempotencyKey) {
    return byIdempotencyKey ?? null
  }

  return byChargeId ?? null
}

function eventBelongsToPayment(eventRow: PaymentEventRow, payment: PaymentRow, providerChargeId?: string): boolean {
  const eventPayload: unknown = eventRow.payload
  const eventData = isRecord(eventPayload) && isRecord(eventPayload.data)
    ? eventPayload.data
    : undefined
  const eventIdempotencyKey = payloadString(eventData?.idempotencyKey)
  return eventRow.paymentId === payment.id
    || (!!providerChargeId && eventRow.providerChargeId === providerChargeId)
    || (!!payment.providerChargeId && eventRow.providerChargeId === payment.providerChargeId)
    || eventIdempotencyKey === payment.idempotencyKey
}

async function loadInvoiceEvents(
  tx: any,
  tenantId: string,
  invoiceId: string,
  payment: PaymentRow,
  providerChargeId?: string,
): Promise<PaymentEvent[]> {
  const rows = await tx
    .select()
    .from(paymentEvents)
    .where(and(eq(paymentEvents.tenantId, tenantId), eq(paymentEvents.invoiceId, invoiceId)))

  return rows.filter((row: PaymentEventRow) => eventBelongsToPayment(row, payment, providerChargeId)).map((row: PaymentEventRow) => ({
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
  invoice: InvoiceRow
  payment: PaymentRow
  derived: DerivedPaymentState
  clock: Clock
}): Promise<boolean> {
  const { tx, tenantId, invoiceId, providerChargeId, invoice, payment, derived, clock } = params

  if (derived.status === 'failed' && (payment.status === 'pending' || payment.status === 'unknown')) {
    await tx
      .update(payments)
      .set({
        status: 'failed',
        updatedAt: clock.now(),
      })
      .where(and(eq(payments.id, payment.id), eq(payments.tenantId, tenantId)))
    return true
  }

  const chargeSucceeded = derived.status === 'succeeded' || derived.status === 'refunded'
  if (!chargeSucceeded || payment.status === 'succeeded' || payment.status === 'refunded') {
    return true
  }

  if (!invoice || invoice.status !== 'open') {
    return false
  }

  await tx
    .update(payments)
    .set({
      status: 'succeeded',
      providerChargeId: providerChargeId ?? payment.providerChargeId,
      updatedAt: clock.now(),
    })
    .where(and(eq(payments.id, payment.id), eq(payments.tenantId, tenantId)))

  const paidAmount = derived.chargedAmount > 0n
    ? derived.chargedAmount
    : payment.amount
  await payInvoiceTransaction(tenantId, invoiceId, paidAmount, undefined, clock, tx)
  return true
}

async function applyRefundSettlements(params: {
  tx: any
  tenantId: string
  invoiceId: string
  payment: PaymentRow
  providerChargeId: string | undefined
  derived: DerivedPaymentState
  clock: Clock
}) {
  const { tx, tenantId, invoiceId, payment, providerChargeId, derived, clock } = params

  for (const refundEventId of derived.appliedRefundEventIds) {
    const [eventRow] = await tx
      .select()
      .from(paymentEvents)
      .where(and(eq(paymentEvents.tenantId, tenantId), eq(paymentEvents.eventId, refundEventId)))

    if (
      !eventRow
      || eventRow.invoiceId !== invoiceId
      || !eventBelongsToPayment(eventRow, payment, providerChargeId)
    ) {
      continue
    }

    const [existingRefund] = await tx
      .select()
      .from(paymentRefunds)
      .where(and(eq(paymentRefunds.tenantId, tenantId), eq(paymentRefunds.sourceEventId, refundEventId)))

    if (existingRefund) {
      continue
    }

    const eventPayload: unknown = eventRow.payload
    const eventData = isRecord(eventPayload) && isRecord(eventPayload.data)
      ? eventPayload.data
      : undefined

    const ledgerTxId = await recordRefundTransaction(
      tenantId,
      invoiceId,
      BigInt(eventRow.amount),
      `Webhook refund ${refundEventId}`,
      undefined,
      clock,
      tx,
    )

    const [refundRecord] = await tx.insert(paymentRefunds).values({
      tenantId,
      paymentId: payment.id,
      invoiceId,
      providerRefundId: payloadString(eventData?.refundId) ?? null,
      sourceEventId: refundEventId,
      amount: BigInt(eventRow.amount),
      currency: eventRow.currency,
      ledgerTransactionId: ledgerTxId,
    }).returning({ id: paymentRefunds.id })

    if (!refundRecord) {
      throw new Error(`Failed to record refund ${refundEventId}`)
    }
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

type EventValidation = { status: 'ready' | 'deferred' } | { status: 'rejected', reason: string }

async function validatePaymentEvent(params: {
  tx: any
  tenantId: string
  invoiceId: string
  invoice: InvoiceRow
  payment: PaymentRow
  eventType: string
  amount: bigint
  currency: string
}): Promise<EventValidation> {
  const { tx, tenantId, invoiceId, invoice, payment, eventType, amount, currency } = params

  if (currency !== invoice.currency || currency !== payment.currency) {
    return { status: 'rejected', reason: 'Webhook currency does not match invoice and payment currency' }
  }

  if (eventType !== 'refund.succeeded') {
    return amount === payment.amount
      ? { status: 'ready' }
      : { status: 'rejected', reason: 'Webhook amount does not match payment amount' }
  }

  if (amount <= 0n || amount > payment.amount) {
    return { status: 'rejected', reason: 'Webhook refund amount is outside the payment amount' }
  }

  const [refundTotal] = await tx
    .select({
      total: sql<string>`coalesce(sum(${paymentRefunds.amount}), 0)`,
    })
    .from(paymentRefunds)
    .where(and(
      eq(paymentRefunds.tenantId, tenantId),
      eq(paymentRefunds.invoiceId, invoiceId),
    ))

  const alreadyRefunded = BigInt(refundTotal?.total ?? '0')
  if (amount <= BigInt(invoice.amountPaid) - alreadyRefunded) {
    return { status: 'ready' }
  }
  // A refund can arrive before the corresponding charge is settled.
  return invoice.status === 'paid'
    ? { status: 'rejected', reason: 'Webhook refund amount exceeds the remaining paid amount' }
    : { status: 'deferred' }
}

export async function settleInboxItem(
  tx: any,
  tenantId: string,
  inboxId: string,
  deps: ProcessorDeps,
): Promise<boolean> {
  const { clock } = deps

  const [item]: [WebhookInboxRow | undefined] = await tx
    .select()
    .from(webhookInbox)
    .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

  if (!item || item.status === 'processed' || item.status === 'rejected') {
    return false
  }

  const payloadResult = webhookPayloadSchema.safeParse(item.payload)
  if (!payloadResult.success) {
    throw new Error(`Invalid stored webhook payload: ${payloadResult.error.message}`)
  }
  const payload: WebhookPayload = payloadResult.data

  const eventId = payload.eventId || item.eventId
  const eventTypeResult = webhookEventTypeSchema.safeParse(payload.eventType ?? item.eventType)
  if (!eventTypeResult.success) {
    throw new Error('Webhook event type missing or invalid')
  }
  const eventType: WebhookEventType = eventTypeResult.data
  if (!eventType) {
    throw new Error('Webhook event type missing')
  }
  const data = payload.data
  const invoiceId = payload.invoiceId ?? payloadString(data?.invoiceId)
  const rawAmount = payload.amount ?? data?.amount ?? '0'
  const amount = payloadAmount(rawAmount)
  const currency = payload.currency ?? payloadString(data?.currency) ?? 'USD'
  const providerChargeId = payload.providerChargeId ?? payloadString(data?.chargeId)
  const providerIdempotencyKey = eventType === 'refund.succeeded'
    ? undefined
    : payload.idempotencyKey ?? payloadString(data?.idempotencyKey)
  const occurredAt = payload.occurredAt
    ? parseIsoDate(payload.occurredAt)
    : (item.occurredAt ?? clock.now())

  if (!invoiceId) {
    throw new Error('Webhook payload missing invoiceId')
  }

  const invoiceRows: InvoiceRow[] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
    .for('update')
  const [invoice] = invoiceRows

  if (!invoice) {
    return false
  }

  const [currentItem] = await tx
    .select({ status: webhookInbox.status })
    .from(webhookInbox)
    .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

  if (!currentItem || currentItem.status === 'processed' || currentItem.status === 'rejected') {
    return false
  }

  const payment = await findPaymentForEvent(
    tx,
    tenantId,
    providerIdempotencyKey,
    providerChargeId,
    invoiceId,
  )

  if (!payment) {
    return false
  }

  const validation = await validatePaymentEvent({
    tx,
    tenantId,
    invoiceId,
    invoice,
    payment,
    eventType,
    amount,
    currency,
  })
  if (validation.status === 'deferred') {
    return false
  }
  if (validation.status === 'rejected') {
    await tx
      .update(webhookInbox)
      .set({ status: 'rejected', lastError: validation.reason, nextRetryAt: null })
      .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))
    return false
  }

  await tx.insert(paymentEvents).values({
    tenantId,
    paymentId: payment.id,
    invoiceId,
    eventId,
    eventType,
    providerChargeId: providerChargeId ?? null,
    amount,
    currency,
    occurredAt,
    payload,
  }).onConflictDoNothing()

  const domainEvents = await loadInvoiceEvents(tx, tenantId, invoiceId, payment, providerChargeId)
  const derived = derivePaymentState(domainEvents)

  const chargeSettled = await applyChargeSettlement({
    tx,
    tenantId,
    invoiceId,
    providerChargeId,
    invoice,
    payment,
    derived,
    clock,
  })

  if (!chargeSettled) {
    return false
  }

  await applyRefundSettlements({
    tx,
    tenantId,
    invoiceId,
    payment,
    providerChargeId,
    derived,
    clock,
  })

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
  catch (err: unknown) {
    await withTenant(tenantId, async (tx: any) => {
      const [item] = await tx
        .select()
        .from(webhookInbox)
        .where(and(eq(webhookInbox.id, inboxId), eq(webhookInbox.tenantId, tenantId)))

      if (!item || item.status === 'processed' || item.status === 'rejected') {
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
          lastError: errorMessage(err),
        })
        .where(and(
          eq(webhookInbox.id, inboxId),
          eq(webhookInbox.tenantId, tenantId),
          or(eq(webhookInbox.status, 'pending'), eq(webhookInbox.status, 'failed')),
        ))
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
    const rows: { id: string }[] = await tx
      .select({ id: webhookInbox.id })
      .from(webhookInbox)
      .where(and(
        eq(webhookInbox.tenantId, tenantId),
        or(
          eq(webhookInbox.status, 'pending'),
          and(eq(webhookInbox.status, 'failed'), lte(webhookInbox.nextRetryAt, clock.now())),
        ),
      ))
    return rows.map(row => row.id)
  })

  let processed = 0
  for (const inboxId of pendingIds) {
    try {
      await processWebhookInboxItem(inboxId, { clock, tenantId })
      processed++
    }
    catch (error) {
      console.error('Webhook inbox processing failed:', { tenantId, inboxId, error })
    }
  }
  return processed
}
