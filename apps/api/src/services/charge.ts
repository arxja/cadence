import type { Clock, Money } from '@cadence/domain'
import type { ProviderSim } from '@cadence/provider-sim'
import { db, withTenant } from '@cadence/db'
import { invoices, payments } from '@cadence/db/src/schema'
import { payInvoiceTransaction } from '@cadence/ledger'
import { and, eq } from 'drizzle-orm'
import { prepareJson } from '../lib/money-codec'
import { executeIdempotent } from '../middleware/idempotency'

export async function chargeInvoice(params: {
  tenantId: string
  invoiceId: string
  idempotencyKey: string
  amount: Money
  currency: string
  clock: Clock
  provider: ProviderSim
  client?: any
}): Promise<{ status: number, body: any }> {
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
      execute: async (): Promise<{ status: number, body: any }> => {
        const [inv] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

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

        const [existingPaymentForKey] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, idempotencyKey)))

        const providerIdempotencyKey = existingPaymentForKey
          ? `${idempotencyKey}:${clock.nowInstant()}`
          : idempotencyKey

        const chargeRes = await provider.charge({
          tenantId,
          invoiceId,
          amount,
          currency,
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
              clientRef: idempotencyKey,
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
