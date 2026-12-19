# 0010 — ORM boundary

## Context
The ledger requires database-enforced triggers, deferred constraints, and RLS
policies. An ORM that hides SQL would make those constraints less reviewable.

## Options
- Raw `pg` everywhere.
- ORM everywhere, including triggers and RLS.
- ORM for the typed schema and queries; hand-written SQL for triggers and RLS.

## Decision
Drizzle ORM and Drizzle Kit own the typed schema and generated migrations.
Triggers, RLS policies, and database functions are `drizzle-kit generate --custom`
SQL migrations, written and reviewed by hand. Never use `drizzle-kit push`;
never let a trigger or RLS policy live only in TypeScript.

## Cost to change later
Switching ORM would not touch the hand-written SQL constraints.
