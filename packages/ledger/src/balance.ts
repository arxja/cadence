import { db } from '@cadence/db'
import { ledgerEntries } from '@cadence/db/src/schema'
import { sql } from 'drizzle-orm'

export async function getAccountBalance(tenantId: string, accountId: string): Promise<bigint> {
  const result = await db
    .select({
      net: sql<string>`coalesce(sum(case when ${ledgerEntries.direction} = 'debit' then ${ledgerEntries.amount} else -${ledgerEntries.amount} end), 0)`,
    })
    .from(ledgerEntries)
    .where(sql`${ledgerEntries.tenantId} = ${tenantId} and ${ledgerEntries.accountId} = ${accountId}`)

  return BigInt(result[0]?.net ?? '0')
}
