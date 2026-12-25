/* eslint-disable antfu/no-top-level-await */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { drizzle as drizzlePg } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const usePglite = process.env.NODE_ENV === 'test' || process.env.DATABASE_URL === 'pglite://'

let dbInstance: any
let sqlClientInstance: any

if (usePglite) {
  const client = new PGlite()
  await client.waitReady
  const migrationsDir = path.resolve(__dirname, '../migrations')
  if (fs.existsSync(migrationsDir)) {
    const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()
    for (const file of files) {
      const migrationSql = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
      try {
        await client.exec(migrationSql)
      }
      catch (err: unknown) {
        console.error(`Failed to apply PGlite migration ${file}:`, err)
        throw err
      }
    }
  }
  await client.exec('SET ROLE app_user')
  sqlClientInstance = client
  dbInstance = drizzlePglite(client, { schema })
}
else {
  const connectionString = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/cadence'
  sqlClientInstance = postgres(connectionString)
  dbInstance = drizzlePg(sqlClientInstance, { schema })
}

export const db = dbInstance
export const sqlClient = sqlClientInstance

/**
 * Run a function under a tenant context using session/transaction-local configuration or RLS setup.
 */
export async function withTenant<T>(tenantId: string, fn: (txClient: any) => Promise<T>): Promise<T> {
  return await db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`)
    return await fn(tx)
  })
}
