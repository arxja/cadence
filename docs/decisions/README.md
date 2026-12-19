# Decisions

Every decision that is expensive to reverse once invoices exist gets a numbered
record here. Each has four sections: Context, Options, Decision, Cost to change
later.

## Domain decisions

| #    | Decision               | Status   | Summary                                                     |
| ---- | ---------------------- | -------- | ----------------------------------------------------------- |
| 0001 | Money and rounding     | Accepted | Integer minor units; round per line; residual cent explicit |
| 0002 | Ledger model           | Accepted | Double-entry, append-only, balances derived                 |
| 0003 | Invoice immutability   | Accepted | Finalize → open; corrections via credit notes only          |
| 0004 | Time semantics         | Accepted | UTC instants; tenant-tz boundaries; days granularity        |
| 0005 | Idempotency contract   | Accepted | `(tenant_id, key)` scope; 24 h; 409 on payload change       |
| 0006 | Access rules           | Accepted | Pure function; 7-day grace for past_due                     |
| 0007 | Tenant scoping and IDs | Accepted | `tenant_id` + RLS + uuid                                    |

## Runtime and infrastructure decisions

| #    | Decision        | Status   | Summary                                         |
| ---- | --------------- | -------- | ----------------------------------------------- |
| 0008 | Runtime split   | Accepted | Hono API + cron; Next.js UI only                |
| 0009 | Background work | Accepted | `node-cron` in Hono process, advisory lock      |
| 0010 | ORM boundary    | Accepted | Drizzle for schema; hand SQL for triggers/RLS   |
| 0011 | Database        | Accepted | Neon Postgres only; `jsonb` over a second store |
| 0012 | OpenAPI source  | Accepted | Zod route schemas → YAML → Kubb SDK             |

## Adding a record

Create `NNNN-short-title.md` with the four sections, number sequentially, update
this index in the same PR. If the decision changes `docs/architecture.md`,
cross-reference it there too.
