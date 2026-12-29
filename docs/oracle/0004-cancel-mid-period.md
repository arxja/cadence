# Oracle Scenario 4 — Cancel Mid-Period with Credit

## Overview
Comparison of mid-period subscription cancellation with proration credit issued to the customer between Stripe test mode and Cadence.

## Scenario Parameters
- Customer: Diana Prince (`diana@example.com`)
- Plan: Monthly SaaS Plan ($30.00 / month)
- Billing Period: 30 days
- Change Event: Cancellation requested at day 10, leaving 20 days remaining in the billing period.

## Calculations & Ledger Impact
1. **Unused Credit:**
   - $30.00 × (20 / 30) = $20.00 credit (2000 minor units)
2. **Ledger Posting:**
   - Credit note issued for $20.00.
   - Debit: Revenue (4000) — $20.00
   - Credit: Customer Credit Liability (2100) or Accounts Receivable (1100) — $20.00

## Result & Verification
- **Totals Match:** Stripe and Cadence both credit $20.00 for the 20 unused days upon immediate cancellation ($0.00 difference).
- **Immutability & Invariants:** Ledger remains balanced and append-only.
