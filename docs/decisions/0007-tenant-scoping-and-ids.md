# 0007 — Tenant scoping and IDs

## Context
A single database holds multiple tenants. Every query must be scoped so one
tenant's key cannot read or change another tenant's objects.

## Options
- Application-level `WHERE tenant_id = ?` only.
- `tenant_id` on every row plus database-enforced RLS.

## Decision
`tenant_id uuid NOT NULL` on every tenant-scoped table. Row-level security
enabled on every tenant-scoped table, policy keyed on
`current_setting('app.current_tenant_id')`. The API sets that context per request
via `withTenant`. RLS fails closed: no context → zero rows.

IDs are `uuid` (Postgres `gen_random_uuid()`). Single operator login via a hashed
admin token. Tenant API keys stored as hashes.

## Cost to change later
Every table and every query.
