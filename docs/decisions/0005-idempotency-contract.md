# 0005 — Idempotency contract

## Context
Clients retry. Webhooks are delivered at least once. Duplicate requests and
duplicate events must not create duplicate charges or duplicate ledger entries.

## Options
- No idempotency; rely on client discipline.
- Idempotency keys per tenant, with stored responses and conflict detection.

## Decision
Idempotency key scope: `(tenant_id, idempotency_key)`.
Retention: 24 hours.
Same key with the same payload: replay the stored status and body.
Same key with a different payload: reject with `409 idempotency_key_reuse`.
The unique-constraint insert and the effect happen in the **same transaction** —
no check-then-act.

Webhook dedupe is separate: it uses the `webhook_inbox` primary key, not the
idempotency table.

## Cost to change later
Client code depends on replay and conflict semantics.
