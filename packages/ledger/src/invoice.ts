import type { Clock, InvoiceState, Money } from '@cadence/domain'
import { db, withTenant } from '@cadence/db'
import { creditNotes, invoices, ledgerAccounts, ledgerEntries, ledgerTransactions, paymentRefunds } from '@cadence/db/src/schema'
import { SystemClock, transitionInvoice } from '@cadence/domain'
import { and, eq, sql } from 'drizzle-orm'
import { STANDARD_ACCOUNTS } from './chart-of-accounts'
import { postTransaction } from './post'

function storedInvoiceState(value: string): InvoiceState {
  switch (value) {
    case 'draft':
    case 'open':
    case 'paid':
    case 'void':
    case 'uncollectible':
      return value
    default:
      throw new Error(`Unknown invoice state: ${value}`)
  }
}

async function getAccountByNameOrCode(tenantId: string, code: string, tx: any) {
  const [account] = await tx
    .select()
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.code, code)))

  if (!account) {
    throw new Error(`Ledger account with code ${code} not found for tenant ${tenantId}`)
  }
  return account.id
}

function creditNoteMemoPrefix(invoiceId: string): string {
  return `Credit note for invoice ${invoiceId}: `
}

async function getAllocatedCredits(tenantId: string, invoiceId: string, accountCode: string, tx: any): Promise<Money> {
  // Historical credit notes use this memo prefix; the posted credit account records their allocation.
  const [result] = await tx
    .select({ total: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)` })
    .from(ledgerEntries)
    .innerJoin(ledgerTransactions, and(
      eq(ledgerEntries.tenantId, ledgerTransactions.tenantId),
      eq(ledgerEntries.transactionId, ledgerTransactions.id),
    ))
    .innerJoin(ledgerAccounts, and(
      eq(ledgerEntries.tenantId, ledgerAccounts.tenantId),
      eq(ledgerEntries.accountId, ledgerAccounts.id),
    ))
    .where(and(
      eq(ledgerEntries.tenantId, tenantId),
      eq(ledgerEntries.direction, 'credit'),
      eq(ledgerAccounts.code, accountCode),
      sql`starts_with(${ledgerTransactions.memo}, ${creditNoteMemoPrefix(invoiceId)})`,
    ))

  return BigInt(result?.total ?? '0')
}

export async function getInvoiceOutstandingAmount(
  tenantId: string,
  invoice: Pick<typeof invoices.$inferSelect, 'id' | 'amountDue' | 'amountPaid'>,
  tx: any,
): Promise<Money> {
  const arCredits = await getAllocatedCredits(tenantId, invoice.id, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)
  return invoice.amountDue - invoice.amountPaid - arCredits
}

export async function finalizeInvoiceTransaction(
  tenantId: string,
  invoiceId: string,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executeFinalize = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(storedInvoiceState(inv.status), 'finalize')

    await tx
      .update(invoices)
      .set({
        status: nextStatus,
        updatedAt: clock.now(),
      })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

    const arId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)
    const revId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.REVENUE.code, tx)

    const txId = await postTransaction(
      tenantId,
      `Finalize invoice ${invoiceId}`,
      [
        { accountId: arId, direction: 'debit', amount: inv.amountDue },
        { accountId: revId, direction: 'credit', amount: inv.amountDue },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeFinalize(tx))
  }
  else {
    return await executeFinalize(client)
  }
}

export async function payInvoiceTransaction(
  tenantId: string,
  invoiceId: string,
  amountPaid: Money,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executePay = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
      .for('update')

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const currentStatus = storedInvoiceState(inv.status)
    if (currentStatus !== 'open' && currentStatus !== 'uncollectible') {
      throw new Error(`Invoice ${invoiceId} with status ${inv.status} cannot accept payment`)
    }

    if (amountPaid <= 0n) {
      throw new Error('Payment amount must be positive')
    }

    const outstandingAmount = await getInvoiceOutstandingAmount(tenantId, inv, tx)
    if (amountPaid > outstandingAmount) {
      throw new Error('Payment amount cannot exceed outstanding invoice amount')
    }

    const newAmountPaid = inv.amountPaid + amountPaid
    const nextStatus = amountPaid === outstandingAmount
      ? transitionInvoice(currentStatus, 'pay')
      : inv.status

    await tx
      .update(invoices)
      .set({
        status: nextStatus,
        amountPaid: newAmountPaid,
        updatedAt: clock.now(),
      })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

    const cashId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.CASH.code, tx)
    const arId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)

    const txId = await postTransaction(
      tenantId,
      `Payment for invoice ${invoiceId}`,
      [
        { accountId: cashId, direction: 'debit', amount: amountPaid },
        { accountId: arId, direction: 'credit', amount: amountPaid },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executePay(tx))
  }
  else {
    return await executePay(client)
  }
}

export async function voidInvoiceTransaction(
  tenantId: string,
  invoiceId: string,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executeVoid = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
      .for('update')

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(storedInvoiceState(inv.status), 'void')
    const remainingAmount = await getInvoiceOutstandingAmount(tenantId, inv, tx)
    if (remainingAmount <= 0n) {
      throw new Error(`Invoice ${invoiceId} has no remaining unpaid amount`)
    }

    await tx
      .update(invoices)
      .set({
        status: nextStatus,
        updatedAt: clock.now(),
      })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

    const revId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.REVENUE.code, tx)
    const arId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)

    const txId = await postTransaction(
      tenantId,
      `Void invoice ${invoiceId}`,
      [
        { accountId: revId, direction: 'debit', amount: remainingAmount },
        { accountId: arId, direction: 'credit', amount: remainingAmount },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeVoid(tx))
  }
  else {
    return await executeVoid(client)
  }
}

export async function markInvoiceUncollectibleTransaction(
  tenantId: string,
  invoiceId: string,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executeUncollectible = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
      .for('update')

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(storedInvoiceState(inv.status), 'mark_uncollectible')
    const remainingAmount = await getInvoiceOutstandingAmount(tenantId, inv, tx)
    if (remainingAmount <= 0n) {
      throw new Error(`Invoice ${invoiceId} has no remaining unpaid amount`)
    }

    await tx
      .update(invoices)
      .set({
        status: nextStatus,
        updatedAt: clock.now(),
      })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))

    const badDebtId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.BAD_DEBT.code, tx)
    const arId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)

    const txId = await postTransaction(
      tenantId,
      `Mark invoice ${invoiceId} uncollectible`,
      [
        { accountId: badDebtId, direction: 'debit', amount: remainingAmount },
        { accountId: arId, direction: 'credit', amount: remainingAmount },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeUncollectible(tx))
  }
  else {
    return await executeUncollectible(client)
  }
}

export async function issueCreditNoteTransaction(
  tenantId: string,
  invoiceId: string,
  amount: Money,
  reason: string,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executeCreditNote = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
      .for('update')

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    if (inv.status === 'draft') {
      throw new Error('Cannot issue a credit note for a draft invoice')
    }
    if (inv.status === 'void') {
      throw new Error('Cannot issue a credit note for a void invoice')
    }
    if (amount <= 0n) {
      throw new Error('Credit note amount must be positive')
    }

    const eligibleAmount = inv.status === 'paid'
      ? inv.amountPaid - await getAllocatedCredits(tenantId, invoiceId, STANDARD_ACCOUNTS.CUSTOMER_CREDIT.code, tx)
      : await getInvoiceOutstandingAmount(tenantId, inv, tx)
    if (amount > eligibleAmount) {
      throw new Error('Credit note amount cannot exceed remaining invoice amount')
    }

    await tx.insert(creditNotes).values({
      tenantId,
      invoiceId,
      amount,
      reason,
    })

    const revId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.REVENUE.code, tx)

    let creditAccountId: string
    if (inv.status === 'paid') {
      creditAccountId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.CUSTOMER_CREDIT.code, tx)
    }
    else {
      creditAccountId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code, tx)
    }

    const txId = await postTransaction(
      tenantId,
      creditNoteMemoPrefix(invoiceId) + reason,
      [
        { accountId: revId, direction: 'debit', amount },
        { accountId: creditAccountId, direction: 'credit', amount },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeCreditNote(tx))
  }
  else {
    return await executeCreditNote(client)
  }
}

export async function recordRefundTransaction(
  tenantId: string,
  invoiceId: string,
  amount: Money,
  reason: string,
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  const executeRefund = async (tx: any) => {
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)))
      .for('update')

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    if (inv.status !== 'paid') {
      throw new Error(`Cannot refund invoice ${invoiceId} with status ${inv.status}`)
    }

    if (amount <= 0n) {
      throw new Error('Refund amount must be positive')
    }

    const [refundTotal] = await tx
      .select({
        total: sql<string>`coalesce(sum(${paymentRefunds.amount}), 0)`,
      })
      .from(paymentRefunds)
      .where(and(
        eq(paymentRefunds.tenantId, tenantId),
        eq(paymentRefunds.invoiceId, invoiceId),
      ))

    const refundedAmount = BigInt(refundTotal?.total ?? '0')
    const remainingRefundableAmount = inv.amountPaid - refundedAmount

    if (amount > remainingRefundableAmount) {
      throw new Error('Refund amount cannot exceed remaining refundable amount')
    }

    const revId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.REVENUE.code, tx)
    const cashId = await getAccountByNameOrCode(tenantId, STANDARD_ACCOUNTS.CASH.code, tx)

    const txId = await postTransaction(
      tenantId,
      `Refund for invoice ${invoiceId}: ${reason}`,
      [
        { accountId: revId, direction: 'debit', amount },
        { accountId: cashId, direction: 'credit', amount },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executeRefund(tx))
  }
  else {
    return await executeRefund(client)
  }
}
