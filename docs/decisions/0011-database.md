# 0011 — Database

## Context
The core is relational: invoices, line items, ledger entries, idempotency keys,
tenant isolation.

## Options
- Postgres + a document store (e.g. MongoDB).
- Postgres only, with `jsonb` for semi-structured data.

## Decision
Neon Postgres only. No MongoDB. Provider payloads and other semi-structured data
go in `jsonb` columns in Postgres. One datastore, one backup surface, one
transaction boundary.

## Cost to change later
High if a second datastore is ever added: RLS, transactions, and the ledger all
assume one Postgres.
