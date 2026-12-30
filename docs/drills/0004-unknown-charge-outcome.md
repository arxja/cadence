# Drill 4: Unknown Charge Outcome & Idempotent Recovery

## Scenario
A charge request times out or returns a delayed/unknown outcome (HTTP 202) from the payment provider.

## Expected Failure Mode
Issuing a second charge request (double charging the customer) because the first charge status was unknown.

## Observed System Behavior
- `chargeInvoice` commits both the `idempotency_keys` record and a `payments` row with `status='unknown'` in a single transaction, storing the `202` response.
- Concurrent or repeated requests with the same idempotency key replay the stored `202` response without calling `provider.charge` again.
- A unique partial index (`payments_active_invoice_uq`) prevents charging the same invoice twice even across different idempotency keys while an active/unknown charge exists.
- `runReconciliation` queries provider events for the tenant, discovers the delayed charge's `charge.succeeded` event after the clock advances, and settles the payment and invoice via the shared idempotent pipeline.
- Reconciliation never calls `provider.charge`, so the provider charge call count remains `1`.

## Invariant / DB Proof
- `idempotency_keys (tenant_id, key)` is unique and stores the stored status/response for 24 hours.
- `payments_active_invoice_uq` enforces at most one active payment per `(tenant_id, invoice_id)`.
- `reconciliation_runs` records a completed run with `events_scanned` and `payments_reconciled`.
- Ledger balances after settlement are Cash `5000`, AR `0`, Revenue `-5000`, proving the charge was posted exactly once.

## Test Reference
`apps/api/tests/idempotency.i4.test.ts` and `apps/api/tests/reconciliation.test.ts` (Drill 4 scenario)
