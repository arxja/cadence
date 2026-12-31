import type { Clock, Money } from '@cadence/domain'
import { db } from '@cadence/db'
import { creditNotes, invoices, ledgerAccounts, paymentRefunds } from '@cadence/db/src/schema'
import { SystemClock, transitionInvoice } from '@cadence/domain'
import { and, eq, sql } from 'drizzle-orm'
import { STANDARD_ACCOUNTS } from './chart-of-accounts'
import { postTransaction } from './post'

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

    const nextStatus = transitionInvoice(inv.status as any, 'finalize')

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
    return await db.transaction(async (tx: any) => await executeFinalize(tx))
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

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(inv.status as any, 'pay')
    const newAmountPaid = inv.amountPaid + amountPaid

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
    return await db.transaction(async (tx: any) => await executePay(tx))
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

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(inv.status as any, 'void')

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
        { accountId: revId, direction: 'debit', amount: inv.amountDue },
        { accountId: arId, direction: 'credit', amount: inv.amountDue },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await db.transaction(async (tx: any) => await executeVoid(tx))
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

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
    }

    const nextStatus = transitionInvoice(inv.status as any, 'mark_uncollectible')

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
        { accountId: badDebtId, direction: 'debit', amount: inv.amountDue },
        { accountId: arId, direction: 'credit', amount: inv.amountDue },
      ],
      effectiveAt,
      clock,
      tx,
    )

    return txId
  }

  if (client === db) {
    return await db.transaction(async (tx: any) => await executeUncollectible(tx))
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

    if (!inv) {
      throw new Error(`Invoice ${invoiceId} not found`)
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
      `Credit note for invoice ${invoiceId}: ${reason}`,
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
    return await db.transaction(async (tx: any) => await executeCreditNote(tx))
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
    return await db.transaction(async (tx: any) => await executeRefund(tx))
  }
  else {
    return await executeRefund(client)
  }
}
