import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export async function runMigrations(): Promise<void> {
  console.warn('Running migrations...')
  const connectionString = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/cadence'
  const sqlClient = postgres(connectionString, { max: 1 })
  const migrationDb = drizzle(sqlClient)
  await migrate(migrationDb, { migrationsFolder: path.resolve(__dirname, '../migrations') })
  await sqlClient.end()
  console.warn('Migrations completed.')
}
