# Oracle Scenario 1 — Monthly Renewal

## Overview
Comparison of a standard monthly subscription renewal lifecycle between Stripe test mode and Cadence.

## Scenario Parameters
- Plan: Monthly SaaS Plan ($30.00 / month, USD)
- Customer: Alice Smith (`alice@example.com`)
- Billing Cycle: 1 Month anchored on the 1st of the month.
- Action: Subscription created, trial converted or first period billed, invoice finalized, payment succeeded.

## Lifecycle Steps & Ledger Impact

1. **Invoice Finalization (Draft → Open)**
   - **Cadence Ledger Posting:**
     - Debit: Accounts Receivable (1100) — $30.00 (3000 minor units)
     - Credit: Revenue (4000) — $30.00 (3000 minor units)
   - **Stripe Equivalent:** Invoice status transitions to `open`, creating an open balance of $30.00 tied to the customer invoice object.

2. **Payment Succeeded (Open → Paid)**
   - **Cadence Ledger Posting:**
     - Debit: Cash / Clearing (1000) — $30.00 (3000 minor units)
     - Credit: Accounts Receivable (1100) — $30.00 (3000 minor units)
   - **Stripe Equivalent:** Charge succeeds via payment intent, invoice status transitions to `paid`, and account balance is settled.

## Result & Verification
- **Totals Match:** Both Stripe and Cadence record exactly $30.00 billed and collected for the period with zero discrepancy ($0.00 difference).
- **Double-Entry Balance:** Cadence ledger invariants (I1–I3) hold true across the entire renewal and payment cycle.
