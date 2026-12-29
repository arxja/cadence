# Change Request 1 — Partial Refund of Last Invoice

## Date
June 2026

## Request
Support needs the ability to refund part of the last finalized and paid invoice for a customer without voiding the entire invoice or disrupting accounting records.

## Decision
- Implement partial refunds via **Credit Notes** and corresponding ledger adjustments.
- A credit note is issued against a paid invoice for a specific amount.
- **Ledger Impact:**
  - Debit: Revenue (4000) or Refund Expense (5000) — refund amount
  - Credit: Cash / Clearing (1000) or Accounts Receivable (1100) — refund amount
- Finalized invoices remain immutable; credit notes are append-only correction entities linked to the invoice.

## Cost to Change
Requires credit note schema tables, ledger posting rules for refunds, and API endpoint support in later milestones.
