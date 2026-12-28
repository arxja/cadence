import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  keyHash: varchar('key_hash', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('api_keys_tenant_idx').on(table.tenantId),
])

export const customers = pgTable('customers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  email: varchar('email', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('customers_tenant_idx').on(table.tenantId),
  unique('customers_tenant_email_uq').on(table.tenantId, table.email),
])

export const plans = pgTable('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 255 }).notNull(),
  interval: varchar('interval', { length: 32 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('plans_tenant_idx').on(table.tenantId),
  unique('plans_id_tenant_uq').on(table.id, table.tenantId),
])

export const prices = pgTable('prices', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  planId: uuid('plan_id').notNull(),
  unitAmount: bigint('unit_amount', { mode: 'bigint' }).notNull(),
  currency: varchar('currency', { length: 3 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('prices_tenant_idx').on(table.tenantId),
  index('prices_plan_idx').on(table.planId),
  foreignKey({
    columns: [table.tenantId, table.planId],
    foreignColumns: [plans.tenantId, plans.id],
  }).onDelete('cascade'),
  check('prices_unit_amount_nonnegative', sql`${table.unitAmount} >= 0`),
])

export const idempotencyKeys = pgTable('idempotency_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  key: varchar('key', { length: 255 }).notNull(),
  response: text('response'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('idempotency_keys_tenant_idx').on(table.tenantId),
  unique('idempotency_keys_tenant_key_uq').on(table.tenantId, table.key),
])

export const webhookInbox = pgTable('webhook_inbox', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  eventId: varchar('event_id', { length: 255 }).notNull(),
  rawBody: text('raw_body').notNull(),
  status: varchar('status', { length: 32 }).notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('webhook_inbox_tenant_idx').on(table.tenantId),
  unique('webhook_inbox_event_uq').on(table.eventId),
])

export const ledgerAccounts = pgTable('ledger_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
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
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  memo: text('memo'),
  effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('ledger_transactions_tenant_idx').on(table.tenantId),
  unique('ledger_transactions_id_tenant_uq').on(table.id, table.tenantId),
])

export const ledgerEntries = pgTable('ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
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

export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  customerId: uuid('customer_id').notNull().references(() => customers.id, { onDelete: 'restrict' }),
  subscriptionId: uuid('subscription_id'),
  status: varchar('status', { length: 32 }).notNull().default('draft'),
  currency: varchar('currency', { length: 3 }).notNull(),
  amountDue: bigint('amount_due', { mode: 'bigint' }).notNull().default(0n),
  amountPaid: bigint('amount_paid', { mode: 'bigint' }).notNull().default(0n),
  dueDate: timestamp('due_date', { withTimezone: true }),
  periodStart: timestamp('period_start', { withTimezone: true }),
  periodEnd: timestamp('period_end', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('invoices_tenant_idx').on(table.tenantId),
  index('invoices_customer_idx').on(table.customerId),
  unique('invoices_id_tenant_uq').on(table.id, table.tenantId),
])

export const invoiceLineItems = pgTable('invoice_line_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  invoiceId: uuid('invoice_id').notNull(),
  description: text('description').notNull(),
  unitAmount: bigint('unit_amount', { mode: 'bigint' }).notNull(),
  quantity: bigint('quantity', { mode: 'bigint' }).notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('invoice_line_items_tenant_idx').on(table.tenantId),
  index('invoice_line_items_invoice_idx').on(table.invoiceId),
  foreignKey({
    columns: [table.tenantId, table.invoiceId],
    foreignColumns: [invoices.tenantId, invoices.id],
  }).onDelete('cascade'),
])

export const creditNotes = pgTable('credit_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  invoiceId: uuid('invoice_id').notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('credit_notes_tenant_idx').on(table.tenantId),
  index('credit_notes_invoice_idx').on(table.invoiceId),
  foreignKey({
    columns: [table.tenantId, table.invoiceId],
    foreignColumns: [invoices.tenantId, invoices.id],
  }).onDelete('restrict'),
])
