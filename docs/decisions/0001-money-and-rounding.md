# 0001 — Money and rounding

## Context
Amounts are stored, summed, prorated, and compared. A single float drift breaks
reconciliation with the provider and the ledger.

## Options
- Decimal / numeric columns; round per invoice
- Integer minor units; round per line

## Decision
Integer minor units (`bigint`). Round per line, half-up. If rounding leaves a
residual cent vs the invoice total, post it as an explicit adjustment line — never
hide it. Currency stored alongside every amount.

## Cost to change later
Every stored amount and every past invoice would be re-derived.