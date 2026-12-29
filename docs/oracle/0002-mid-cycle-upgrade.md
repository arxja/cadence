# Oracle Scenario 2 — Mid-Cycle Upgrade

## Overview
Comparison of a mid-cycle subscription upgrade (from $30/mo to $60/mo with 15 days remaining in a 30-day period) between Stripe test mode and Cadence.

## Scenario Parameters
- Customer: Bob Jones (`bob@example.com`)
- Original Plan: Basic SaaS Plan ($30.00 / month)
- Target Plan: Pro SaaS Plan ($60.00 / month)
- Billing Period: 30 days (e.g. June 1 to July 1)
- Change Event: Upgrade occurs exactly at day 15 (June 16), with 15 days remaining.

## Calculations & Ledger Impact
1. **Unused Credit (Old Plan):**
   - $30.00 × (15 / 30) = $15.00 credit (1500 minor units)
   - Ledger: Debit Revenue (4000), Credit Accounts Receivable (1100) — $15.00
2. **New Plan Charge (Remaining Period):**
   - $60.00 × (15 / 30) = $30.00 charge (3000 minor units)
   - Ledger: Debit Accounts Receivable (1100), Credit Revenue (4000) — $30.00
3. **Net Invoice Total:**
   - $30.00 (charge) - $15.00 (credit) = $15.00 net due.
   - Ledger transaction balances: total debits equal total credits.

## Result & Verification
- **Totals Match:** Both Stripe and Cadence calculate a net proration invoice of $15.00 for the mid-cycle upgrade ($0.00 difference).
- **Invariants:** I1–I3 and I6 property test hold successfully.
