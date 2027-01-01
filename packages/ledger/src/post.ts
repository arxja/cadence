import type { Clock, Money } from '@cadence/domain'
import { db, withTenant } from '@cadence/db'
import { ledgerEntries, ledgerTransactions } from '@cadence/db/src/schema'
import { SystemClock } from '@cadence/domain'

export interface LedgerLine {
  accountId: string
  direction: 'debit' | 'credit'
  amount: Money
}

export async function postTransaction(
  tenantId: string,
  memo: string | undefined,
  lines: LedgerLine[],
  effectiveAt?: Date,
  clock: Clock = new SystemClock(),
  client: any = db,
): Promise<string> {
  let debitSum = 0n
  let creditSum = 0n

  for (const line of lines) {
    if (line.amount <= 0n) {
      throw new Error('Ledger entry amount must be positive')
    }
    if (line.direction === 'debit') {
      debitSum += line.amount
    }
    else if (line.direction === 'credit') {
      creditSum += line.amount
    }
    else {
      throw new Error(`Invalid direction: ${line.direction}`)
    }
  }

  if (debitSum !== creditSum) {
    throw new Error(`Unbalanced transaction: debits (${debitSum}) must equal credits (${creditSum})`)
  }

  const executePost = async (tx: any) => {
    const [txRecord] = await tx
      .insert(ledgerTransactions)
      .values({
        tenantId,
        memo,
        effectiveAt: effectiveAt ?? clock.now(),
      })
      .returning({ id: ledgerTransactions.id })

    if (!txRecord) {
      throw new Error('Failed to create ledger transaction')
    }

    if (lines.length > 0) {
      await tx.insert(ledgerEntries).values(
        lines.map(line => ({
          tenantId,
          transactionId: txRecord.id,
          accountId: line.accountId,
          direction: line.direction,
          amount: line.amount,
        })),
      )
    }

    return txRecord.id
  }

  if (client === db) {
    return await withTenant(tenantId, async (tx: any) => await executePost(tx))
  }
  else {
    return await executePost(client)
  }
}
