# Drill 1: Duplicate Webhook Delivery

## Scenario
A payment provider delivers the exact same webhook event (`charge.succeeded`) multiple times concurrently or sequentially due to network retries.

## Expected Failure Mode
Without proper deduplication, duplicate events would trigger double ledger posting (crediting cash / debiting AR multiple times) or duplicate state updates.

## Observed System Behavior
- The route verifies the HMAC signature against the raw body before parsing JSON.
- Duplicate deliveries are acknowledged with `200` and `{ received: true, deduplicated: true }` without inserting a second inbox row.
- `webhook_inbox` insertion uses `ON CONFLICT (event_id) DO NOTHING` and returns the existing row as deduplicated.
- The async processor inserts normalized events into `payment_events` with `ON CONFLICT (event_id) DO NOTHING`.
- `derivePaymentState` deduplicates by `eventId` before folding, so repeated event deliveries never change the derived state or post ledger entries twice.

## Invariant / DB Proof
- `webhook_inbox` has `CONSTRAINT webhook_inbox_event_uq UNIQUE (event_id)`.
- `payment_events` has `CONSTRAINT payment_events_event_id_uq UNIQUE (event_id)`.
- `payment_refunds` has `CONSTRAINT payment_refunds_tenant_event_uq UNIQUE (tenant_id, source_event_id)`.
- Settlement transitions only fire once per state change and per refund source event.

## Test Reference
`apps/api/tests/webhook-http.test.ts` and `apps/api/tests/webhook-replay.i5.test.ts`
