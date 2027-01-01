import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export async function runMigrations(): Promise<void> {
  console.warn('Running migrations...')
  const connectionString = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/cadence'
  const sqlClient = postgres(connectionString, { max: 1 })
  const migrationDb = drizzle(sqlClient)
  try {
    await migrate(migrationDb, {
      migrationsFolder: path.resolve(__dirname, '../migrations'),
    })
  }
  finally {
    await sqlClient.end()
  }
  console.warn('Migrations completed.')
}

if (import.meta.main) {
  runMigrations().catch((error) => {
    console.error('Migration failed:', error)
    process.exitCode = 1
  })
}
