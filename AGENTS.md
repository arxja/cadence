# Agent brief

Subscription billing with an append-only double-entry ledger.
Educational and experimental. Not a Stripe Billing or Lago competitor.

## Your job

You are working on ONE milestone. Its green flags are the definition of done.
Do not implement anything outside its scope. If something feels necessary but is
not in the milestone, stop and say so; do not add it.

## Hard rules - never violate

- Money: integer minor units, `Money` from `@cadence/domain/money`. Never float/`number` for amounts.
- Time: comes from the injected `Clock`. Never `Date.now()` / `new Date()` in domain, ledger, or routes.
- Ledger entries and transactions are append-only. Never UPDATE or DELETE. Corrections are new entries.
- Finalized invoices are immutable. Corrections are credit notes and new invoices.
- Every tenant-scoped query carries `tenant_id` or runs under `withTenant` (RLS).
- Idempotency: the unique-constraint insert and the effect happen in the SAME transaction. No check-then-act.
- Webhooks: verify signature against the raw body BEFORE parsing; dedupe via `webhook_inbox` PK inside the same transaction; acknowledge fast, process async.
- No balance column. Balances are derived from entries.
- Do not swallow errors. Do not retry without backoff. Do not trust event order.
- Do not weaken or skip a test to make it pass. Test edits require human approval.
- Shared dev/- dependencies will be installed in root to prevent duplication

## Before setting an implementation done

- `pnpm run check` green

## Hand-written (not delegated)

Money type, ledger posting, proration, invoice state machine, idempotency, access
function, invariant tests, decision records. If your PR touches these files, flag it.
