import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { ledgerAccounts, ledgerEntries, ledgerTransactions } from '@cadence/db/src/schema'
import { eq, sql } from 'drizzle-orm'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { getAccountBalance } from '../src/balance'
import { STANDARD_ACCOUNTS } from '../src/chart-of-accounts'
import { postTransaction } from '../src/post'

describe('ledger Invariants (M1 Core)', () => {
  async function insertAccount(tenantId: string, code: string, name: string, type: string) {
    const [account] = await withTenant(tenantId, async (tx: any) =>
      tx.insert(ledgerAccounts).values({
        tenantId,
        code,
        name,
        type,
      }).returning({ id: ledgerAccounts.id }))
    if (!account)
      throw new Error('Failed to create account')
    return account
  }

  it('i1: every transaction balances (sum of debits equals sum of credits) and unbalanced insert rejected', async () => {
    const tenantId = randomUUID()
    const acc1 = await insertAccount(tenantId, STANDARD_ACCOUNTS.CASH.code, STANDARD_ACCOUNTS.CASH.name, STANDARD_ACCOUNTS.CASH.type)
    const acc2 = await insertAccount(tenantId, STANDARD_ACCOUNTS.REVENUE.code, STANDARD_ACCOUNTS.REVENUE.name, STANDARD_ACCOUNTS.REVENUE.type)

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
    const acc1 = await insertAccount(tenantId, '1099', 'Cash DB Test', 'asset')

    await expect(
      withTenant(tenantId, async (tx: any) => {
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
    const acc1 = await insertAccount(tenantId, '1001', 'Cash 2', 'asset')
    const acc2 = await insertAccount(tenantId, '4001', 'Revenue 2', 'revenue')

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
    const acc1 = await insertAccount(tenantId, '1002', 'Cash 3', 'asset')
    const acc2 = await insertAccount(tenantId, '4002', 'Revenue 3', 'revenue')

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

    await expectAppendOnly(withTenant(tenantId, tx => tx.execute(sql`update ${ledgerEntries} set amount = 200 where tenant_id = ${tenantId} and transaction_id = ${txId}`)))
    await expectAppendOnly(withTenant(tenantId, tx => tx.execute(sql`delete from ${ledgerEntries} where tenant_id = ${tenantId} and transaction_id = ${txId}`)))
    await expectAppendOnly(withTenant(tenantId, tx => tx.execute(sql`update ${ledgerTransactions} set memo = 'changed' where tenant_id = ${tenantId} and id = ${txId}`)))
    await expectAppendOnly(withTenant(tenantId, tx => tx.execute(sql`delete from ${ledgerTransactions} where tenant_id = ${tenantId} and id = ${txId}`)))
  })

  it('i10: ledger tables are isolated by tenant RLS', async () => {
    const tenantA = randomUUID()
    const tenantB = randomUUID()

    await insertAccount(tenantA, '1003', 'Tenant A Cash', 'asset')
    await insertAccount(tenantB, '1003', 'Tenant B Cash', 'asset')

    expect(await db.select().from(ledgerAccounts)).toEqual([])

    const tenantARows = await withTenant(tenantA, async tx =>
      tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.tenantId, tenantA)))
    expect(tenantARows).toHaveLength(1)
    expect(tenantARows[0].name).toBe('Tenant A Cash')

    await expect(
      withTenant(tenantA, async tx =>
        tx.insert(ledgerAccounts).values({
          tenantId: tenantB,
          code: '1004',
          name: 'Cross-tenant account',
          type: 'asset',
        })),
    ).rejects.toThrow()
  })
})
