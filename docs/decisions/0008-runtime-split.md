# 0008 — Runtime split

## Context
The core includes scheduled work (renewals, retries, reconciliation) and an HTTP
API consumed by the dashboard, the portal, and external tenant apps. Next.js
route handlers run only on request and cannot run timers on serverless hosts.

## Options
- All in Next.js (route handlers + instrumentation.ts cron).
- Billing API and scheduler in one long-running Hono service; Next.js as UI only.

## Decision
Billing API and scheduler run in one Hono (`@hono/node-server`) long-running Node
service. Next.js is dashboard and portal only and consumes the generated SDK.
Next.js never queries billing tables directly.

## Cost to change later
Moving routes back into Next.js would re-couple the SDK version to the frontend
release cycle and force the scheduler into a workaround.
