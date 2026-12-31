import type { IncomingMessage, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'
import process from 'node:process'
import { SystemClock } from '@cadence/domain'
import { ProviderSim } from '@cadence/provider-sim'
import { createApp } from './app'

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

server.listen(port, () => {
  process.stdout.write(`Cadence API listening on http://localhost:${port}\n`)
})
