# 0006 — Access rules

## Context
The tenant's app asks whether a customer currently has access. The answer must be
deterministic from stored facts and must define what happens when a payment fails.

## Options
- Store an `active` flag updated by handlers.
- Derive access from subscription state, invoice state, and time.

## Decision
Access is a pure function of subscription state, invoice state, and time. The
response always carries `{ allow, reason, validUntil }`.

Rules:
- `trialing` or `active`, period not ended → allow.
- `past_due` → allow during a 7-day grace window from the first failed charge,
  then deny. `validUntil` is the end of the grace window.
- `canceled` → deny.

## Cost to change later
Who keeps access when a payment fails, and every client that reads `validUntil`.
