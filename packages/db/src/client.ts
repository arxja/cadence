import process from 'node:process'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

const connectionString = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/cadence'

export const sqlClient = postgres(connectionString)
export const db = drizzle(sqlClient, { schema })

/**
 * Run a function under a tenant context using session/transaction-local configuration or RLS setup.
 */
export async function withTenant<T>(tenantId: string, fn: (txClient: typeof db) => Promise<T>): Promise<T> {
  // In M0/M2, this sets up the tenant context (e.g. SET LOCAL app.current_tenant_id)
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL app.current_tenant_id = ${tenantId}`)
    return await fn(db)
  })
}
