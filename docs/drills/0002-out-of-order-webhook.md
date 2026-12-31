# Drill 2: Out-of-Order Webhook Delivery & Reconciliation

## Scenario
Webhook events arrive out of order (e.g., `refund.succeeded` arriving before `charge.succeeded`, or `charge.succeeded` being temporarily dropped and recovered via reconciliation).

## Expected Failure Mode
Premature processing of refunds before a charge has succeeded, or missed event application leading to desynced invoice state.

## Observed System Behavior
- Pure `derivePaymentState` sorts events canonically by `(occurredAt, eventTypePrecedence, eventId)` where `charge.succeeded` takes precedence over `refund.succeeded`.
- `refund.succeeded` events arriving before `charge.succeeded` are held pending and only applied once `charge.succeeded` is present.
- The async processor loads all payment events for the invoice, re-derives state, and applies missing payment/invoice settlement then refund ledger effects idempotently.
- `runReconciliation` scans missed provider events, inserts them into `webhook_inbox` with `ON CONFLICT (event_id) DO NOTHING`, and replays settlement through the same pipeline without initiating charges.

## Invariant / DB Proof
- `payment_events.event_id` is unique, so replayed events are stored once.
- `payment_refunds (tenant_id, source_event_id)` is unique, so each refund posts exactly one Revenue/Cash ledger transaction.
- Each reconciliation run records `reconciliation_runs` (`status='completed'`, `events_scanned`, `payments_reconciled`, `summary`, `started_at`, `completed_at`).
- Final ledger balances after full charge + full refund are Cash `0`, AR `0`, Revenue `0`.

## Test Reference
`apps/api/tests/webhook-replay.i5.test.ts` and `apps/api/tests/reconciliation.test.ts` (Drill 2 scenario)
