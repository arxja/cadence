import type { IncomingMessage, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'
import process from 'node:process'
import { db, runMigrations, tenants } from '@cadence/db'
import { SystemClock } from '@cadence/domain'
import { ProviderSim } from '@cadence/provider-sim'
import { createApp } from './app'
import { drainPendingWebhooks } from './webhooks/processor'

const webhookSecret = process.env.WEBHOOK_SECRET
if (!webhookSecret)
  throw new Error('WEBHOOK_SECRET is required')

const portValue = process.env.PORT ?? '3000'
const port = Number(portValue)
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error(`Invalid PORT: ${portValue}`)

const clock = new SystemClock()
const provider = new ProviderSim({ clock, webhookSecret })
export const app = createApp({ clock, provider, webhookSecret })

function copyHeaders(source: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(source.headers)) {
    if (value !== undefined) {
      headers.set(name, Array.isArray(value)
        ? value.join(', ')
        : value)
    }
  }
  return headers
}

async function readBody(request: IncomingMessage): Promise<Uint8Array | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD')
    return undefined

  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const protocol = request.socket instanceof Object && 'encrypted' in request.socket && request.socket.encrypted
      ? 'https'
      : 'http'
    const url = new URL(request.url ?? '/', `${protocol}://${request.headers.host ?? 'localhost'}`)
    const body = await readBody(request)

    const webRequest = new Request(url, {
      method: request.method ?? 'GET',
      headers: copyHeaders(request),
      body: body
        ? new Uint8Array(body).buffer
        : null,
    })

    const webResponse = await app.fetch(webRequest)
    response.statusCode = webResponse.status
    webResponse.headers.forEach((value, name) => response.setHeader(name, value))
    response.end(Buffer.from(await webResponse.arrayBuffer()))
  }
  catch (error) {
    console.error(error)
    response.statusCode = 500
    response.end('Internal Server Error')
  }
}

const server = createServer((request, response) => {
  void handleRequest(request, response)
})

let draining = false

async function drainAllPendingWebhooks(): Promise<void> {
  if (draining)
    return
  draining = true
  try {
    const tenantRows = await db.select({ id: tenants.id }).from(tenants)
    for (const tenant of tenantRows) {
      await drainPendingWebhooks(tenant.id, { clock })
    }
  }
  catch (error) {
    console.error('Webhook drain failed:', error)
  }
  finally {
    draining = false
  }
}

async function start(): Promise<void> {
  await runMigrations()

  const drainer = setInterval(() => {
    void drainAllPendingWebhooks()
  }, 5000)
  drainer.unref()

  await drainAllPendingWebhooks()

  server.listen(port, () => {
    process.stdout.write(`Cadence API listening on http://localhost:${port}\n`)
  })
}

start().catch((error) => {
  console.error('Failed to start Cadence API:', error)
  process.exit(1)
})
