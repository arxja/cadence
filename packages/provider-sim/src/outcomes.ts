import type { Money, PaymentEventType } from '@cadence/domain'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'

export type ProviderOutcome = 'success' | 'decline' | 'delayed'

export type DeliveryMode = 'normal' | 'duplicate' | 'out_of_order' | 'dropped'

export interface ProviderEvent {
  eventId: string
  eventType: PaymentEventType
  tenantId: string
  invoiceId: string
  paymentId?: string
  providerChargeId?: string
  amount: string
  currency: string
  occurredAt: string
  data: Record<string, unknown>
}

export interface ChargeResult {
  status: 'success' | 'failed' | 'unknown'
  chargeId?: string
  amount?: Money
  currency?: string
  declineCode?: string
  clientRef?: string
  reason?: string
}

export interface RefundResult {
  status: 'success' | 'failed'
  refundId?: string
  amount?: Money
  currency?: string
}

export function signWebhookPayload(rawBody: string, secret: string): string {
  const hmac = createHmac('sha256', secret).update(rawBody).digest('hex')
  return `sha256=${hmac}`
}

export function verifyWebhookSignature(rawBody: string, signature: string | undefined, secret: string): boolean {
  if (!signature)
    return false
  try {
    const expected = signWebhookPayload(rawBody, secret)
    const expectedBuf = Buffer.from(expected)
    const sigBuf = Buffer.from(signature)
    if (expectedBuf.length !== sigBuf.length)
      return false
    return timingSafeEqual(expectedBuf, sigBuf)
  }
  catch {
    return false
  }
}
