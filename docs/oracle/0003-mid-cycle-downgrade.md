# Oracle Scenario 3 — Mid-Cycle Downgrade

## Overview
Comparison of a mid-cycle subscription downgrade (from $60/mo to $30/mo with 15 days remaining in a 30-day period) between Stripe test mode and Cadence.

## Scenario Parameters
- Customer: Charlie Brown (`charlie@example.com`)
- Original Plan: Pro SaaS Plan ($60.00 / month)
- Target Plan: Basic SaaS Plan ($30.00 / month)
- Billing Period: 30 days
- Change Event: Downgrade occurs at day 15, with 15 days remaining.

## Calculations & Ledger Impact
1. **Unused Credit (Old Plan):**
   - $60.00 × (15 / 30) = $30.00 credit (3000 minor units)
2. **New Plan Charge (Remaining Period):**
   - $30.00 × (15 / 30) = $15.00 charge (1500 minor units)
3. **Net Invoice Total:**
   - $15.00 (charge) - $30.00 (credit) = -$15.00 net (customer credit balance / proration credit).

## Result & Verification
- **Totals Match:** Stripe and Cadence both issue a negative invoice / credit balance of $15.00 applied to the customer's account ($0.00 difference).
- **Ledger Balance:** Balanced transaction recorded.
