# 0002 — Ledger model

## Context
Every money movement must be explainable from an append-only record. Editing or
deleting history destroys the audit trail and makes balances untrustworthy.

## Options
- Single-entry: one row per movement, balances stored or derived.
- Double-entry: balanced debits and credits, balances derived.

## Decision
Double-entry, append-only. Every transaction's debits equal its credits. Entries
and transactions are never updated or deleted; corrections are new entries.
Balances are derived by summing entries — there is no balance column.

Chart of accounts (v1, simplified):
- Asset: Receivables, Cash (provider clearing)
- Liability: Customer credit
- Revenue: Revenue
- Expense: Bad debt

## Cost to change later
History must be re-derived and the audit trail breaks.
