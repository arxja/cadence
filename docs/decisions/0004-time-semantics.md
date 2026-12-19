# 0004 — Time semantics

## Context
Billing periods, renewals, and proration depend on time. Local dates, DST
transitions, and month-end anchors cause silent off-by-one-day errors.

## Options
- Store local dates; compute periods in local time.
- Store UTC instants; compute period boundaries in the tenant's timezone.

## Decision
Timestamps are stored as `timestamptz` (UTC instants). Period boundaries are
computed in the tenant's timezone, anchored on the subscription's start day.
Month-end anchors keep the last day of the month (Jan 31 → Feb 28/29 → Mar 31).
Proration granularity is **days**; rounding is per line half-up (see 0001).

## Cost to change later
Every future invoice; month-end, DST, and leap-day behavior across all tenants.
