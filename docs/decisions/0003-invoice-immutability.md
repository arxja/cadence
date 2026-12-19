# 0003 — Invoice immutability

## Context
A finalized invoice is a document the customer has seen. Editing it in place makes
totals untrustworthy and cannot be reconciled against what was sent.

## Options
- Edit in place until paid.
- Finalize, then correct with credit notes and new invoices.

## Decision
Draft is editable. Once `open`, amounts, currency, period dates, customer, and
subscription are frozen (enforced by a database trigger). Corrections happen only
via credit notes and new invoices.

Allowed status transitions:
- draft → open
- open → paid | void | uncollectible
- uncollectible → paid | void
- paid → (terminal; does not return to open)
- void → (terminal)

Line items inherit the parent invoice's status: no edits after the parent leaves
`draft`.

## Cost to change later
Trust in invoices already sent to customers.
