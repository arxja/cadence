import type { Clock } from '@cadence/domain'
import { createHmac } from 'node:crypto'
import { idempotencyKeys } from '@cadence/db/src/schema'
import { timestampToDate } from '@cadence/domain'
import { and, eq, sql } from 'drizzle-orm'

export class IdempotencyInProgressError extends Error {
  constructor() {
    super('Idempotency key is currently processing')
    this.name = 'IdempotencyInProgressError'
  }
}

export interface IdempotentResult<T> {
  status: number
  body: T | IdempotencyKeyReuseBody
  replayed: boolean
}

export interface IdempotencyKeyReuseBody {
  error: 'idempotency_key_reuse'
  message: string
}

export function canonicalJson(obj: unknown): string {
  return JSON.stringify(obj, (_, v) => (typeof v === 'bigint'
    ? v.toString()
    : v))
}

export function sha256(str: string): string {
  return createHmac('sha256', 'idempotency-hasher').update(str).digest('hex')
}

export async function executeIdempotent<T>(params: {
  tenantId: string
  idempotencyKey: string
  requestPayload: unknown
  clock: Clock
  tx: any
  execute: () => Promise<{ status: number, body: T }>
}): Promise<IdempotentResult<T>> {
  const { tenantId, idempotencyKey, requestPayload, clock, tx, execute } = params

  const requestHash = sha256(canonicalJson(requestPayload))
  const now = clock.now()
  const nowInstant = clock.nowInstant()
  const expiresAt = timestampToDate(nowInstant + 24 * 60 * 60 * 1000)

  const [inserted] = await tx.insert(idempotencyKeys).values({
    tenantId,
    key: idempotencyKey,
    requestHash,
    statusCode: null,
    response: null,
    createdAt: now,
    expiresAt,
  }).onConflictDoUpdate({
    target: [idempotencyKeys.tenantId, idempotencyKeys.key],
    set: {
      requestHash,
      statusCode: null,
      response: null,
      createdAt: now,
      expiresAt,
    },
    where: sql`${idempotencyKeys.expiresAt} <= ${now}`,
  }).returning({ id: idempotencyKeys.id })

  if (!inserted) {
    const [existing] = await tx
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.tenantId, tenantId), eq(idempotencyKeys.key, idempotencyKey)))

    if (!existing) {
      throw new Error('Failed to resolve idempotency key conflict')
    }

    if (existing.requestHash !== requestHash) {
      return {
        status: 409,
        body: { error: 'idempotency_key_reuse', message: 'Idempotency key reused with different request payload' },
        replayed: false,
      }
    }

    if (existing.statusCode === null || existing.statusCode === undefined) {
      throw new IdempotencyInProgressError()
    }

    if (existing.response === null) {
      throw new Error('Stored idempotency response is missing')
    }

    return {
      status: existing.statusCode,
      body: JSON.parse(existing.response) as T,
      replayed: true,
    }
  }

  const result = await execute()

  await tx
    .update(idempotencyKeys)
    .set({
      statusCode: result.status,
      response: JSON.stringify(result.body),
    })
    .where(and(eq(idempotencyKeys.tenantId, tenantId), eq(idempotencyKeys.key, idempotencyKey)))

  return {
    status: result.status,
    body: result.body,
    replayed: false,
  }
}
