import type { Clock, Money } from '@cadence/domain'
import type { ProviderSim } from '@cadence/provider-sim'
import { Hono } from 'hono'
import { jsonToMoney } from '../lib/money-codec'
import { chargeInvoice } from '../services/charge'

export function createChargesRouter(deps: { clock: Clock, provider: ProviderSim }) {
  const app = new Hono()

  app.post('/v1/invoices/:id/charge', async (c) => {
    const tenantId = c.req.header('x-tenant-id')
    const idempotencyKey = c.req.header('idempotency-key')

    if (!tenantId || !idempotencyKey) {
      return c.json({ error: 'missing_headers', message: 'x-tenant-id and idempotency-key headers are required' }, 400)
    }

    const invoiceId = c.req.param('id')
    const body = await c.req.json().catch(() => ({}))

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return c.json({ error: 'invalid_money', message: 'Invalid money value type: request body must be an object' }, 400)
    }

    const bodyRecord = body as Record<string, unknown>

    let amount: Money
    let currency: string

    try {
      amount = jsonToMoney(bodyRecord.amount)
      currency = typeof bodyRecord.currency === 'string'
        ? bodyRecord.currency
        : 'USD'
    }
    catch (err: any) {
      return c.json({ error: 'invalid_money', message: err.message }, 400)
    }

    try {
      const result = await chargeInvoice({
        tenantId,
        invoiceId,
        idempotencyKey,
        amount,
        currency,
        clock: deps.clock,
        provider: deps.provider,
      })

      return c.json(result.body, result.status as any)
    }
    catch (err: any) {
      console.error('Charge route error:', err)
      if (err.name === 'IdempotencyInProgressError') {
        return c.json({ error: 'idempotency_in_progress' }, 409)
      }
      return c.json({ error: 'internal_error', message: err.message }, 500)
    }
  })

  return app
}
