import type { Clock } from '@cadence/domain'
import type { ProviderSim } from '@cadence/provider-sim'
import { withTenant } from '@cadence/db'
import { reconciliationRuns as reconciliationRunsTable, webhookInbox } from '@cadence/db/src/schema'
import { and, eq, lte, or } from 'drizzle-orm'
import { errorMessage } from '../lib/errors'
import { prepareJson } from '../lib/money-codec'
import { parseIsoDate } from '../lib/time'
import { settleInboxItem } from '../webhooks/processor'

export async function runReconciliation(params: {
  tenantId: string
  clock: Clock
  provider: ProviderSim
}): Promise<{ runId: string, eventsScanned: number, paymentsReconciled: number }> {
  const { tenantId, clock, provider } = params

  return await withTenant(tenantId, async (tx: any) => {
    const [run] = await tx.insert(reconciliationRunsTable).values({
      tenantId,
      status: 'running',
      startedAt: clock.now(),
      eventsScanned: 0,
      paymentsReconciled: 0,
    }).returning({ id: reconciliationRunsTable.id })

    const runId = run?.id
    if (!runId) {
      throw new Error('Failed to create reconciliation run')
    }

    try {
      const events = await provider.listEvents({ tenantId })
      const eventsScanned = events.length

      let paymentsReconciled = 0

      for (const ev of events) {
        const [insertedInbox] = await tx.insert(webhookInbox).values({
          tenantId,
          eventId: ev.eventId,
          eventType: ev.eventType,
          payload: prepareJson(ev),
          rawBody: JSON.stringify(ev),
          occurredAt: parseIsoDate(ev.occurredAt),
          status: 'pending',
        }).onConflictDoNothing().returning({ id: webhookInbox.id })

        const inboxId = insertedInbox?.id ?? (await tx
          .select({ id: webhookInbox.id })
          .from(webhookInbox)
          .where(and(
            eq(webhookInbox.tenantId, tenantId),
            eq(webhookInbox.eventId, ev.eventId),
            or(
              eq(webhookInbox.status, 'pending'),
              and(
                eq(webhookInbox.status, 'failed'),
                lte(webhookInbox.nextRetryAt, clock.now()),
              ),
            ),
          )))[0]?.id

        if (inboxId) {
          const settled = await settleInboxItem(tx, tenantId, inboxId, { clock })
          if (settled) {
            paymentsReconciled++
          }
        }
      }

      await tx
        .update(reconciliationRunsTable)
        .set({
          status: 'completed',
          completedAt: clock.now(),
          eventsScanned,
          paymentsReconciled,
          summary: { success: true },
        })
        .where(eq(reconciliationRunsTable.id, runId))

      return { runId, eventsScanned, paymentsReconciled }
    }
    catch (err: unknown) {
      await tx
        .update(reconciliationRunsTable)
        .set({
          status: 'failed',
          completedAt: clock.now(),
          summary: {
            error: errorMessage(err),
          },
        })
        .where(eq(reconciliationRunsTable.id, runId))
      throw err
    }
  })
}
