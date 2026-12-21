import process from 'node:process'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { db, sqlClient } from './client'

async function main() {
  console.warn('Running migrations...')
  await migrate(db, { migrationsFolder: './migrations' })
  console.warn('Migrations completed.')
  await sqlClient.end()
}

main().catch((err) => {
  console.error('Migration failed:', err)
  process.exit(1)
})
