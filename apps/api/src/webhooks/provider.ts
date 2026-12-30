import type { Clock } from '@cadence/domain'
import { withTenant } from '@cadence/db'
import { webhookInbox } from '@cadence/db/src/schema'
import { verifyWebhookSignature } from '@cadence/provider-sim'
import { Hono } from 'hono'
import { z } from 'zod'
import { prepareJson } from '../lib/money-codec'
import { parseIsoDate } from '../lib/time'
import { processWebhookInboxItem } from './processor'

const webhookPayloadSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.enum([
    'charge.pending',
    'charge.succeeded',
    'charge.failed',
    'refund.succeeded',
  ]),
  tenantId: z.string().min(1),
  invoiceId: z.string().min(1).optional(),
  providerChargeId: z.string().min(1).optional(),
  amount: z.union([
    z.string(),
    z.number(),
  ]).optional(),
  currency: z.string().min(1).optional(),
  occurredAt: z.string().min(1).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
}).passthrough()

export function createWebhookRouter(deps: { clock: Clock, webhookSecret: string }) {
  const app = new Hono()

  app.post('/webhooks/provider', async (c) => {
    const rawBody = await c.req.text()
    const signature = c.req.header('x-provider-signature')

    if (!verifyWebhookSignature(rawBody, signature, deps.webhookSecret)) {
      return c.json({ error: 'invalid_signature' }, 401)
    }

    let rawPayload: unknown
    try {
      rawPayload = JSON.parse(rawBody)
    }
    catch {
      return c.json({ error: 'invalid_json' }, 400)
    }

    const parsed = webhookPayloadSchema.safeParse(rawPayload)
    if (!parsed.success) {
      return c.json({ error: 'invalid_payload', issues: parsed.error.issues }, 400)
    }

    const payload = parsed.data
    const { tenantId, eventId, eventType } = payload

    const occurredAt = payload.occurredAt
      ? parseIsoDate(payload.occurredAt)
      : deps.clock.now()

    const { insertedId, deduplicated } = await withTenant(tenantId, async (tx: any) => {
      const [inserted] = await tx
        .insert(webhookInbox)
        .values({
          tenantId,
          eventId,
          eventType,
          payload: prepareJson(rawPayload),
          rawBody,
          occurredAt,
          status: 'pending',
        })
        .onConflictDoNothing()
        .returning({ id: webhookInbox.id })

      return {
        insertedId: inserted?.id,
        deduplicated: !inserted,
      }
    })

    if (insertedId) {
      queueMicrotask(async () => {
        try {
          await processWebhookInboxItem(insertedId, { clock: deps.clock, tenantId })
        }
        catch (err) {
          console.error('Async webhook processor error:', err)
        }
      })
    }

    return c.json({ received: true, deduplicated }, 200)
  })

  return app
}
