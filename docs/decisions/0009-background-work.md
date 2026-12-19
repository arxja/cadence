# 0009 — Background work

## Context
Renewals, retries, and reconciliation must fire on schedule even when no request
arrives. The scheduler must not double-run when more than one API instance is
alive.

## Options
- Hand-rolled polling loop.
- External queue (BullMQ/Redis).
- Postgres-backed scheduler or queue.
- In-process `node-cron` with a Postgres advisory lock.

## Decision
`node-cron` inside the Hono process, guarded by `pg_try_advisory_lock` so only
one instance runs a given job at a time. Job logic lives in `packages/domain`
and `packages/ledger`; the cron file is a short trigger.

Migration path if scale demands: pg-boss (Postgres-backed, transactional
enqueue), then a separate worker process. Neither changes the packages.

## Cost to change later
Low: the scheduler is a file move; the logic is already in packages.
