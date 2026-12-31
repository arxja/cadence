import type { Clock } from '@cadence/domain'
import type { ProviderSim } from '@cadence/provider-sim'
import { Hono } from 'hono'
import { createChargesRouter } from './routes/charges'
import { createWebhookRouter } from './webhooks/provider'

export function createApp(deps: { clock: Clock, provider: ProviderSim, webhookSecret: string }) {
  const app = new Hono()

  app.route('/', createChargesRouter({ clock: deps.clock, provider: deps.provider }))
  app.route('/', createWebhookRouter({ clock: deps.clock, webhookSecret: deps.webhookSecret }))

  app.get('/health', c => c.json({ status: 'ok' }))

  return app
}
