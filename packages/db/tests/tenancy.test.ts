import { db, withTenant } from '@cadence/db'
import { customers, tenants, plans, prices } from '@cadence/db/src/schema'
import { describe, it, expect } from 'vitest'
import { sql } from 'drizzle-orm'

describe('M2 Tenancy & Catalog RLS Tests', () => {
  const tenantAId = '11111111-1111-1111-1111-111111111111'
  const tenantBId = '22222222-2222-2222-2222-222222222222'

  it('1. migration applies cleanly', async () => {
    const result = await db.select().from(tenants)
    expect(Array.isArray(result)).toBe(true)
  })

  it('2. RLS fail-closed: query with no tenant context returns zero rows', async () => {
    const rows = await db.select().from(customers)
    expect(rows).toEqual([])
  })

  it('3. RLS tenant isolation & inserting with tenant mismatch rejected', async () => {
    // Seed tenants (can be inserted directly)
    await db.insert(tenants).values([
      { id: tenantAId, name: 'Tenant A' },
      { id: tenantBId, name: 'Tenant B' },
    ]).onConflictDoNothing()

    // Insert customer into Tenant A under Tenant A context
    await withTenant(tenantAId, async (tx: any) => {
      await tx.insert(customers).values({
        tenantId: tenantAId,
        email: 'alice@a.com',
        name: 'Alice A',
      })
    })

    // Query under Tenant A context returns only Tenant A rows
    await withTenant(tenantAId, async (tx: any) => {
      const rows = await tx.select().from(customers)
      expect(rows.length).toBe(1)
      expect(rows[0].email).toBe('alice@a.com')
    })

    // Query under Tenant B context returns zero rows for Tenant A's customer
    await withTenant(tenantBId, async (tx: any) => {
      const rows = await tx.select().from(customers)
      expect(rows).toEqual([])
    })

    // Inserting a customer with tenantId = B under tenant A context must be rejected by RLS
    await expect(
      withTenant(tenantAId, async (tx: any) => {
        await tx.insert(customers).values({
          tenantId: tenantBId,
          email: 'bob@b.com',
          name: 'Bob B',
        })
      }),
    ).rejects.toThrow()
  })

  it('4. withTenant leak test: context is unset after function returns', async () => {
    await withTenant(tenantAId, async (_tx: any) => {
      // Inside withTenant, setting might be active
    })

    // Outside withTenant, calling a query without context returns zero rows (fail-closed RLS)
    const rows = await db.select().from(customers)
    expect(rows).toEqual([])
  })

  it('5. Unique constraint on (tenant_id, email) and check constraint on prices (unit_amount >= 0)', async () => {
    // Duplicate email under same tenant should fail
    await expect(
      withTenant(tenantAId, async (tx: any) => {
        await tx.insert(customers).values({
          tenantId: tenantAId,
          email: 'alice@a.com',
          name: 'Alice Duplicate',
        })
      }),
    ).rejects.toThrow()

    // Price unit_amount < 0 should fail check constraint
    await expect(
      withTenant(tenantAId, async (tx: any) => {
        const [plan] = await tx.insert(plans).values({
          tenantId: tenantAId,
          name: 'Pro Plan',
          interval: 'month',
        }).returning({ id: plans.id })

        await tx.insert(prices).values({
          tenantId: tenantAId,
          planId: plan.id,
          unitAmount: -100n,
          currency: 'usd',
        })
      }),
    ).rejects.toThrow()
  })
})
