# Architecture

## Runtime topology

    Next.js (dashboard + portal) ── SDK ──▶ Hono API + node-cron ──▶ Neon Postgres
                                                     │
                                                     └──▶ provider-sim (in-process)

Scheduled work (renewals, retries, reconciliation) runs inside the Hono process,
guarded by pg_try_advisory_lock. Job logic lives in packages so it can move to a
separate worker without a rewrite. See decisions 0008, 0009.

## Package DAG

    testkit (dev-only)
       │
       ▼
    domain ◀── ledger ◀── api ──▶ db
       ▲                     ▲
       └── contracts ◀── web │
                             └── e2e (Playwright)

Rules:

- domain has no runtime dependencies
- ledger depends only on domain
- web depends only on contracts (the SDK)
- db and contracts are leaves

## Layout

    apps/api      Hono: routes, webhooks, middleware, cron
    apps/web      Next.js: dashboard + portal, SDK consumer only
    apps/e2e      Playwright smoke journeys
    packages/domain     money, clock, subscription, invoice, proration, period, access, retry
    packages/ledger     post, balance, chart-of-accounts
    packages/db         Drizzle schema, SQL migrations, withTenant, seed
    packages/provider-sim   simulated payment provider
    packages/contracts  openapi.yaml + generated SDK
    packages/testkit    controllable clock, fixtures, fast-check arbitraries

## Invariant enforcement

| Invariant                 | Package          | Mechanism                                                   |
| ------------------------- | ---------------- | ----------------------------------------------------------- |
| I1 debits = credits       | ledger + db      | deferred constraint trigger                                 |
| I2 derived balances only  | ledger           | no balance column; sum queries                              |
| I3 append-only            | db               | BEFORE UPDATE/DELETE trigger                                |
| I4 idempotency            | api + db         | unique constraint + ON CONFLICT in same tx                  |
| I5 event replay           | domain + api     | pure state derivation from stored events                    |
| I6 proration sums         | domain           | pure fn; fast-check + worked example                        |
| I7 contiguous periods     | domain + testkit | controlled clock; property test                             |
| I8 access pure function   | domain           | table-driven tests                                          |
| I9 one invoice per period | db + api         | unique index on (subscription_id, period_start, period_end) |
| I10 tenant isolation      | db + api         | RLS + per-endpoint test                                     |

## Money flow

invoice finalized → AR debit / Revenue credit
payment succeeded → Cash debit / Receivables credit
credit note (unpaid) → Revenue debit / Receivables credit
credit note (paid) → Revenue debit / Customer credit credit
invoice written off → Bad debt debit / Receivables credit

## Non-goals

Real payments, tax, multi-currency, usage-based billing,
discounts, outbound webhooks, revenue-recognition schedule, AI in project 1.

## Decisions

See docs/decisions/0001–0012.
