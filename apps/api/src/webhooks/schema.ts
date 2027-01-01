import { z } from 'zod'

export const webhookEventTypeSchema = z.enum([
  'charge.pending',
  'charge.succeeded',
  'charge.failed',
  'refund.succeeded',
])

export const webhookPayloadSchema = z.object({
  eventId: z.string().min(1),
  eventType: webhookEventTypeSchema,
  tenantId: z.string().min(1).optional(),
  invoiceId: z.string().min(1).optional(),
  providerChargeId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).optional(),
  amount: z.union([
    z.string(),
    z.number(),
  ]).optional(),
  currency: z.string().min(1).optional(),
  occurredAt: z.string().min(1).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
}).passthrough()

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>
export type WebhookEventType = z.infer<typeof webhookEventTypeSchema>
