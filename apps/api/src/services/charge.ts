import type { Clock, Money } from '@cadence/domain'
import type { ProviderSim } from '@cadence/provider-sim'
import type { IdempotentResult } from '../middleware/idempotency'
import { createHash } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { invoices, payments } from '@cadence/db/src/schema'
import { getInvoiceOutstandingAmount, payInvoiceTransaction } from '@cadence/ledger'
import { and, eq, inArray } from 'drizzle-orm'
import { prepareJson } from '../lib/money-codec'
import { executeIdempotent } from '../middleware/idempotency'

export type ChargeResponse
  = | { error: 'invoice_not_found' }
    | { error: 'invalid_invoice_status', status: string }
    | { error: 'amount_mismatch', expectedAmount: string }
    | { error: 'currency_mismatch', expectedCurrency: string }
    | { paymentId: string | undefined, status: 'succeeded', chargeId: string | undefined, amount: string, currency: string }
    | { paymentId: string | undefined, status: 'failed', declineCode: string }
    | { paymentId: string | undefined, status: 'unknown', clientRef: string, reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringProperty(value: unknown, key: string, fallback: string): string {
  if (!isRecord(value))
    return fallback
  const property = value[key]
  return typeof property === 'string'
    ? property
    : fallback
}

function providerKeyForAttempt(tenantId: string, invoiceId: string, attempt: number): string {
  const digest = createHash('sha256')
    .update(`${tenantId}:${invoiceId}:${attempt}`)
    .digest('hex')
  return `cadence:${digest}`
}

export async function chargeInvoice(params: {
  tenantId: string
  invoiceId: string
  idempotencyKey: string
  amount: Money
  currency: string
  clock: Clock
  provider: ProviderSim
  client?: any
}): Promise<IdempotentResult<ChargeResponse>> {
  const { tenantId, invoiceId, idempotencyKey, amount, currency, clock, provider, client = db } = params

  const executeAction = async (tx: any) => {
    return await executeIdempotent({
      tenantId,
      idempotencyKey,
      requestPayload: {
        invoiceId,
        amount: amount.toString(),
        currency,
      },
      clock,
      tx,
      execute: async (): Promise<{ status: number, body: ChargeResponse }> => {
        const [inv] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
          .for('update')

        if (!inv) {
          return {
            status: 404,
            body: { error: 'invoice_not_found' },
          }
        }

        if (inv.status !== 'open') {
          return {
            status: 400,
            body: { error: 'invalid_invoice_status', status: inv.status },
          }
        }

        const [existingActivePayment] = await tx
          .select()
          .from(payments)
          .where(and(
            eq(payments.tenantId, tenantId),
            eq(payments.invoiceId, invoiceId),
            inArray(payments.status, ['pending', 'unknown', 'succeeded']),
          ))

        if (existingActivePayment) {
          if (existingActivePayment.status === 'succeeded') {
            return {
              status: 200,
              body: {
                paymentId: existingActivePayment.id,
                status: 'succeeded',
                chargeId: existingActivePayment.providerChargeId,
                amount: existingActivePayment.amount.toString(),
                currency: existingActivePayment.currency,
              },
            }
          }

          const providerPayload: unknown = existingActivePayment.providerPayload
          return {
            status: 202,
            body: {
              paymentId: existingActivePayment.id,
              status: 'unknown',
              clientRef: stringProperty(providerPayload, 'clientRef', existingActivePayment.idempotencyKey),
              reason: stringProperty(providerPayload, 'reason', 'provider_timeout'),
            },
          }
        }

        const outstandingAmount = await getInvoiceOutstandingAmount(tenantId, inv, tx)
        if (amount !== outstandingAmount) {
          return {
            status: 400,
            body: {
              error: 'amount_mismatch',
              expectedAmount: outstandingAmount.toString(),
            },
          }
        }

        if (currency !== inv.currency) {
          return {
            status: 400,
            body: { error: 'currency_mismatch', expectedCurrency: inv.currency },
          }
        }

        const priorPayments = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.tenantId, tenantId), eq(payments.invoiceId, invoiceId)))
        const providerIdempotencyKey = providerKeyForAttempt(tenantId, invoiceId, priorPayments.length)

        const chargeRes = await provider.charge({
          tenantId,
          invoiceId,
          amount,
          currency: inv.currency,
          idempotencyKey: providerIdempotencyKey,
        })

        if (chargeRes.status === 'success') {
          const [payRecord] = await tx.insert(payments).values({
            tenantId,
            invoiceId,
            idempotencyKey: providerIdempotencyKey,
            providerChargeId: chargeRes.chargeId,
            amount,
            currency,
            status: 'succeeded',
            providerPayload: prepareJson(chargeRes),
          }).returning({ id: payments.id })

          await payInvoiceTransaction(tenantId, invoiceId, amount, undefined, clock, tx)

          return {
            status: 200,
            body: {
              paymentId: payRecord?.id,
              status: 'succeeded',
              chargeId: chargeRes.chargeId,
              amount: amount.toString(),
              currency,
            },
          }
        }
        else if (chargeRes.status === 'failed') {
          const [payRecord] = await tx.insert(payments).values({
            tenantId,
            invoiceId,
            idempotencyKey: providerIdempotencyKey,
            providerChargeId: chargeRes.chargeId,
            amount,
            currency,
            status: 'failed',
            providerPayload: prepareJson(chargeRes),
          }).returning({ id: payments.id })

          return {
            status: 402,
            body: {
              paymentId: payRecord?.id,
              status: 'failed',
              declineCode: chargeRes.declineCode ?? 'card_declined',
            },
          }
        }
        else {
          const [payRecord] = await tx.insert(payments).values({
            tenantId,
            invoiceId,
            idempotencyKey: providerIdempotencyKey,
            providerChargeId: undefined,
            amount,
            currency,
            status: 'unknown',
            providerPayload: prepareJson(chargeRes),
          }).returning({ id: payments.id })

          return {
            status: 202,
            body: {
              paymentId: payRecord?.id,
              status: 'unknown',
              clientRef: providerIdempotencyKey,
              reason: chargeRes.reason ?? 'provider_timeout',
            },
          }
        }
      },
    })
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeAction(tx))
  }
  else {
    return await executeAction(client)
  }
}
