import { randomUUID } from 'node:crypto'
import { db } from '@cadence/db'
import { ledgerAccounts, ledgerEntries, ledgerTransactions } from '@cadence/db/src/schema'
import { sql } from 'drizzle-orm'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { getAccountBalance } from '../src/balance'
import { STANDARD_ACCOUNTS } from '../src/chart-of-accounts'
import { postTransaction } from '../src/post'

describe('ledger Invariants (M1 Core)', () => {
  it('i1: every transaction balances (sum of debits equals sum of credits) and unbalanced insert rejected', async () => {
    const tenantId = randomUUID()

    const [acc1] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: STANDARD_ACCOUNTS.CASH.code,
      name: STANDARD_ACCOUNTS.CASH.name,
      type: STANDARD_ACCOUNTS.CASH.type,
    }).returning({ id: ledgerAccounts.id })

    const [acc2] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: STANDARD_ACCOUNTS.REVENUE.code,
      name: STANDARD_ACCOUNTS.REVENUE.name,
      type: STANDARD_ACCOUNTS.REVENUE.type,
    }).returning({ id: ledgerAccounts.id })

    if (!acc1 || !acc2)
      throw new Error('Failed to create accounts')

    const txId = await postTransaction(tenantId, 'Balanced tx', [
      { accountId: acc1.id, direction: 'debit', amount: 1000n },
      { accountId: acc2.id, direction: 'credit', amount: 1000n },
    ])
    expect(txId).toBeTypeOf('string')

    await expect(
      postTransaction(tenantId, 'Unbalanced tx', [
        { accountId: acc1.id, direction: 'debit', amount: 1000n },
        { accountId: acc2.id, direction: 'credit', amount: 500n },
      ]),
    ).rejects.toThrow()

    await fc.assert(
      fc.asyncProperty(
        fc.bigInt({ min: 1n, max: 100_000n }),
        async (amount) => {
          const pId = await postTransaction(tenantId, 'Property test tx', [
            { accountId: acc1.id, direction: 'debit', amount },
            { accountId: acc2.id, direction: 'credit', amount },
          ])
          expect(pId).toBeTypeOf('string')
        },
      ),
      { numRuns: 100 },
    )
  }, 15000)

  it('i1-database-boundary: direct db transaction with unbalanced entries rejects at commit', async () => {
    const tenantId = randomUUID()

    const [acc1] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: '1099',
      name: 'Cash DB Test',
      type: 'asset',
    }).returning({ id: ledgerAccounts.id })

    if (!acc1)
      throw new Error('Failed to create account')

    await expect(
      db.transaction(async (tx: any) => {
        const [txRec] = await tx.insert(ledgerTransactions).values({
          tenantId,
          memo: 'Unbalanced direct tx',
        }).returning({ id: ledgerTransactions.id })

        if (!txRec)
          throw new Error('Failed to create transaction')

        await tx.insert(ledgerEntries).values({
          tenantId,
          transactionId: txRec.id,
          accountId: acc1.id,
          direction: 'debit',
          amount: 500n,
        })
      }),
    ).rejects.toThrow()
  })

  it('i2: derived balance equals sum of entries with no balance column', async () => {
    const tenantId = randomUUID()

    const [acc1] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: '1001',
      name: 'Cash 2',
      type: 'asset',
    }).returning({ id: ledgerAccounts.id })

    const [acc2] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: '4001',
      name: 'Revenue 2',
      type: 'revenue',
    }).returning({ id: ledgerAccounts.id })

    if (!acc1 || !acc2)
      throw new Error('Failed to create accounts')

    expect(await getAccountBalance(tenantId, acc1.id)).toBe(0n)

    await postTransaction(tenantId, 'Tx 1', [
      { accountId: acc1.id, direction: 'debit', amount: 5000n },
      { accountId: acc2.id, direction: 'credit', amount: 5000n },
    ])

    expect(await getAccountBalance(tenantId, acc1.id)).toBe(5000n)

    await postTransaction(tenantId, 'Tx 2', [
      { accountId: acc1.id, direction: 'credit', amount: 2000n },
      { accountId: acc2.id, direction: 'debit', amount: 2000n },
    ])

    expect(await getAccountBalance(tenantId, acc1.id)).toBe(3000n)
  })

  it('i3: UPDATE and DELETE on ledger entries and transactions fails with append-only error', async () => {
    const tenantId = randomUUID()

    const [acc1] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: '1002',
      name: 'Cash 3',
      type: 'asset',
    }).returning({ id: ledgerAccounts.id })

    const [acc2] = await db.insert(ledgerAccounts).values({
      tenantId,
      code: '4002',
      name: 'Revenue 3',
      type: 'revenue',
    }).returning({ id: ledgerAccounts.id })

    if (!acc1 || !acc2)
      throw new Error('Failed to create accounts')

    const txId = await postTransaction(tenantId, 'Immutable test tx', [
      { accountId: acc1.id, direction: 'debit', amount: 100n },
      { accountId: acc2.id, direction: 'credit', amount: 100n },
    ])

    const expectAppendOnly = async (promise: Promise<any>) => {
      try {
        await promise
        expect.fail('Expected mutation to be rejected')
      }
      catch (err: any) {
        const msg = `${err?.message ?? ''} ${err?.cause?.message ?? ''}`
        expect(msg).toMatch(/append-only/i)
      }
    }

    await expectAppendOnly(db.execute(sql`update ${ledgerEntries} set amount = 200 where tenant_id = ${tenantId} and transaction_id = ${txId}`))
    await expectAppendOnly(db.execute(sql`delete from ${ledgerEntries} where tenant_id = ${tenantId} and transaction_id = ${txId}`))
    await expectAppendOnly(db.execute(sql`update ${ledgerTransactions} set memo = 'changed' where tenant_id = ${tenantId} and id = ${txId}`))
    await expectAppendOnly(db.execute(sql`delete from ${ledgerTransactions} where tenant_id = ${tenantId} and id = ${txId}`))
  })
})
