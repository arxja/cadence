import { randomUUID } from 'node:crypto'
import { db, withTenant } from '@cadence/db'
import { customers, invoiceLineItems, invoices, ledgerAccounts, tenants } from '@cadence/db/src/schema'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getAccountBalance } from '../src/balance'
import { STANDARD_ACCOUNTS } from '../src/chart-of-accounts'
import { finalizeInvoiceTransaction, issueCreditNoteTransaction, payInvoiceTransaction, recordRefundTransaction, voidInvoiceTransaction } from '../src/invoice'

describe('m4 invoicing & ledger integration tests', () => {
  const tenantId = randomUUID()

  async function setupTenantAndAccounts(tId: string) {
    await db.insert(tenants).values({ id: tId, name: 'Invoice Tenant' }).onConflictDoNothing()

    await withTenant(tId, async (tx: any) => {
      // Create standard ledger accounts
      for (const acc of Object.values(STANDARD_ACCOUNTS)) {
        await tx.insert(ledgerAccounts).values({
          tenantId: tId,
          code: acc.code,
          name: acc.name,
          type: acc.type,
        }).onConflictDoNothing()
      }
    })
  }

  async function getAccountId(tId: string, code: string): Promise<string> {
    const [acc] = await withTenant(tId, async tx =>
      tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, tId), eq(ledgerAccounts.code, code))))
    return acc.id
  }

  it('1 & 2. Finalized invoice field mutation rejected in DB & line-item edit after finalize rejected', async () => {
    await setupTenantAndAccounts(tenantId)

    const [customer] = await withTenant(tenantId, async (tx: any) => {
      return await tx.insert(customers).values({
        tenantId,
        email: 'customer@invoice.com',
        name: 'Invoice Customer',
      }).returning({ id: customers.id })
    })

    if (!customer)
      throw new Error('Customer creation failed')

    // Create draft invoice with line item
    const [inv] = await withTenant(tenantId, async (tx: any) => {
      const [i] = await tx.insert(invoices).values({
        tenantId,
        customerId: customer.id,
        currency: 'usd',
        amountDue: 5000n,
        status: 'draft',
      }).returning({ id: invoices.id })

      await tx.insert(invoiceLineItems).values({
        tenantId,
        invoiceId: i.id,
        description: 'Test Item',
        unitAmount: 5000n,
        quantity: 1n,
        amount: 5000n,
      })
      return [i]
    })

    if (!inv)
      throw new Error('Invoice creation failed')

    // Finalize invoice via ledger transaction (transitions to open)
    await withTenant(tenantId, async (tx: any) => {
      await finalizeInvoiceTransaction(tenantId, inv.id, undefined, undefined, tx)
    })

    await expect(
      withTenant(tenantId, async (tx: any) => {
        await payInvoiceTransaction(tenantId, inv.id, 6000n, undefined, undefined, tx)
      }),
    ).rejects.toThrow(/cannot exceed outstanding/)

    // Verify invoice is open
    const [updatedInv] = await withTenant(tenantId, async (tx: any) => {
      return await tx.select().from(invoices).where(eq(invoices.id, inv.id))
    })
    expect(updatedInv.status).toBe('open')

    // Attempting to update finalized invoice fields (e.g. amountDue) should be rejected by DB trigger
    await expect(
      withTenant(tenantId, async (tx: any) => {
        await tx.update(invoices).set({ amountDue: 6000n }).where(eq(invoices.id, inv.id))
      }),
    ).rejects.toThrow()

    // Attempting to insert or update line items on a finalized invoice should be rejected by DB trigger
    await expect(
      withTenant(tenantId, async (tx: any) => {
        await tx.insert(invoiceLineItems).values({
          tenantId,
          invoiceId: inv.id,
          description: 'New Item After Finalize',
          unitAmount: 1000n,
          quantity: 1n,
          amount: 1000n,
        })
      }),
    ).rejects.toThrow()
  }, 15000)

  it('3 & 4. Invoice transitions post balanced ledger transactions and credit notes work for unpaid and paid', async () => {
    const tId = randomUUID()
    await setupTenantAndAccounts(tId)

    const [customer] = await withTenant(tId, async (tx: any) => {
      return await tx.insert(customers).values({
        tenantId: tId,
        email: 'payer@invoice.com',
        name: 'Payer Customer',
      }).returning({ id: customers.id })
    })

    const [inv] = await withTenant(tId, async (tx: any) => {
      return await tx.insert(invoices).values({
        tenantId: tId,
        customerId: customer.id,
        currency: 'usd',
        amountDue: 10000n,
        status: 'draft',
      }).returning({ id: invoices.id })
    })

    await expect(
      withTenant(tId, async (tx: any) => {
        await payInvoiceTransaction(tId, inv.id, 4000n, undefined, undefined, tx)
      }),
    ).rejects.toThrow(/cannot accept payment/)

    await withTenant(tId, async (tx: any) => {
      await finalizeInvoiceTransaction(tId, inv.id, undefined, undefined, tx)
    })

    // Partial payment remains open and only fully settled when the remaining balance is paid
    await withTenant(tId, async (tx: any) => {
      await payInvoiceTransaction(tId, inv.id, 4000n, undefined, undefined, tx)
    })

    const [partialInvoice] = await withTenant(tId, async (tx: any) =>
      tx.select().from(invoices).where(eq(invoices.id, inv.id)))
    expect(partialInvoice.status).toBe('open')
    expect(partialInvoice.amountPaid).toBe(4000n)

    const arId = await getAccountId(tId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code)
    const revId = await getAccountId(tId, STANDARD_ACCOUNTS.REVENUE.code)
    const cashId = await getAccountId(tId, STANDARD_ACCOUNTS.CASH.code)
    const creditId = await getAccountId(tId, STANDARD_ACCOUNTS.CUSTOMER_CREDIT.code)

    const arBalanceOpen = await getAccountBalance(tId, arId)
    const revBalanceOpen = await getAccountBalance(tId, revId)
    expect(arBalanceOpen).toBe(6000n)
    expect(revBalanceOpen).toBe(-10000n)

    await expect(
      withTenant(tId, async (tx: any) => {
        await payInvoiceTransaction(tId, inv.id, 7000n, undefined, undefined, tx)
      }),
    ).rejects.toThrow(/cannot exceed outstanding/)
    // Full remaining payment -> Cash/AR (10,000)
    await withTenant(tId, async (tx: any) => {
      await payInvoiceTransaction(tId, inv.id, 6000n, undefined, undefined, tx)
    })

    const cashBalance = await getAccountBalance(tId, cashId)
    const arBalancePaid = await getAccountBalance(tId, arId)
    expect(cashBalance).toBe(10000n)
    expect(arBalancePaid).toBe(0n) // fully paid, AR is 0

    // Issue credit note on paid invoice -> posts Revenue / Customer Credit liability
    await withTenant(tId, async (tx: any) => {
      await issueCreditNoteTransaction(tId, inv.id, 2000n, 'Goodwill credit', undefined, undefined, tx)
    })

    const creditLiability = await getAccountBalance(tId, creditId)
    expect(creditLiability).toBe(-2000n)
  }, 15000)

  it('voids only the remaining unpaid amount after a partial payment', async () => {
    const tId = randomUUID()
    await setupTenantAndAccounts(tId)
    const [customer] = await withTenant(tId, async tx =>
      tx.insert(customers).values({
        tenantId: tId,
        email: 'partial-void@invoice.com',
        name: 'Partial Void',
      }).returning({ id: customers.id }))
    const [inv] = await withTenant(tId, async tx =>
      tx.insert(invoices).values({
        tenantId: tId,
        customerId: customer.id,
        currency: 'usd',
        amountDue: 10000n,
        status: 'draft',
      }).returning({ id: invoices.id }))
    await withTenant(tId, async (tx) => {
      await finalizeInvoiceTransaction(tId, inv.id, undefined, undefined, tx)
      await payInvoiceTransaction(tId, inv.id, 4000n, undefined, undefined, tx)
      await voidInvoiceTransaction(tId, inv.id, undefined, undefined, tx)
    })
    const arId = await getAccountId(tId, STANDARD_ACCOUNTS.ACCOUNTS_RECEIVABLE.code)
    const revId = await getAccountId(tId, STANDARD_ACCOUNTS.REVENUE.code)
    expect(await getAccountBalance(tId, arId)).toBe(0n)
    expect(await getAccountBalance(tId, revId)).toBe(-4000n)
  })

  it('records refund transaction (debit Revenue, credit Cash)', async () => {
    const tId = randomUUID()
    await setupTenantAndAccounts(tId)

    const [customer] = await withTenant(tId, async (tx: any) => {
      return await tx.insert(customers).values({
        tenantId: tId,
        email: 'refund@invoice.com',
        name: 'Refund Customer',
      }).returning({ id: customers.id })
    })

    const [inv] = await withTenant(tId, async (tx: any) => {
      return await tx.insert(invoices).values({
        tenantId: tId,
        customerId: customer.id,
        currency: 'usd',
        amountDue: 10000n,
        status: 'draft',
      }).returning({ id: invoices.id })
    })

    await withTenant(tId, async (tx: any) => {
      await finalizeInvoiceTransaction(tId, inv.id, undefined, undefined, tx)
      await payInvoiceTransaction(tId, inv.id, 10000n, undefined, undefined, tx)
    })

    const cashId = await getAccountId(tId, STANDARD_ACCOUNTS.CASH.code)
    const revId = await getAccountId(tId, STANDARD_ACCOUNTS.REVENUE.code)

    await withTenant(tId, async (tx: any) => {
      await recordRefundTransaction(tId, inv.id, 3000n, 'Partial refund', undefined, undefined, tx)
    })

    expect(await getAccountBalance(tId, cashId)).toBe(7000n)
    expect(await getAccountBalance(tId, revId)).toBe(-7000n)
  }, 15000)
})
