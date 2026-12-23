import { sql } from 'drizzle-orm'
import { bigint, foreignKey, index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

export const ledgerAccounts = pgTable('ledger_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  code: varchar('code', { length: 64 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  type: varchar('type', { length: 32 }).notNull(), // 'asset', 'liability', 'equity', 'revenue', 'expense'
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('ledger_accounts_tenant_code_idx').on(table.tenantId, table.code),
  unique('ledger_accounts_id_tenant_uq').on(table.id, table.tenantId),
])

export const ledgerTransactions = pgTable('ledger_transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  memo: text('memo'),
  effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('ledger_transactions_tenant_idx').on(table.tenantId),
  unique('ledger_transactions_id_tenant_uq').on(table.id, table.tenantId),
])

export const ledgerEntries = pgTable('ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  transactionId: uuid('transaction_id').notNull(),
  accountId: uuid('account_id').notNull(),
  direction: varchar('direction', { length: 16 }).notNull(), // 'debit' or 'credit'
  amount: bigint('amount', { mode: 'bigint' }).notNull(), // minor units
}, table => [
  index('ledger_entries_tenant_idx').on(table.tenantId),
  index('ledger_entries_transaction_idx').on(table.transactionId),
  index('ledger_entries_account_idx').on(table.accountId),
  foreignKey({
    columns: [table.tenantId, table.transactionId],
    foreignColumns: [ledgerTransactions.tenantId, ledgerTransactions.id],
  }).onDelete('restrict'),
  foreignKey({
    columns: [table.tenantId, table.accountId],
    foreignColumns: [ledgerAccounts.tenantId, ledgerAccounts.id],
  }).onDelete('restrict'),
  sql`CHECK (${table.direction} IN ('debit', 'credit'))`,
])
