import type { Money } from '@cadence/domain'
import { db } from '@cadence/db'
import { ledgerEntries } from '@cadence/db/src/schema'
import { createMoney } from '@cadence/domain'
import { sql } from 'drizzle-orm'

export async function getAccountBalance(tenantId: string, accountId: string): Promise<Money> {
  const result = await db
    .select({
      net: sql<string>`coalesce(sum(case when ${ledgerEntries.direction} = 'debit' then ${ledgerEntries.amount} else -${ledgerEntries.amount} end), 0)`,
    })
    .from(ledgerEntries)
    .where(sql`${ledgerEntries.tenantId} = ${tenantId} and ${ledgerEntries.accountId} = ${accountId}`)

  return createMoney(BigInt(result[0]?.net ?? '0'))
}
