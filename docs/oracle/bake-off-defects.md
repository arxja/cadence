# Agent Bake-Off Defects Log (M5)

## Overview
Log of defects and edge cases discovered during the M5 agent bake-off where an independent agent implementation of the proration spec was evaluated against I6 test suites.

## Logged Defects
1. **Defect #1: Integer Division Truncation vs Half-Up Rounding**
   - *Description:* The agent initially used integer division (`product / denominator`) without checking the remainder for half-up rounding, causing off-by-one errors when fractional parts were $\ge 0.5$.
   - *Resolution:* Enforced `multiplyByFraction` with explicit half-up rounding rule per decision 0001.
2. **Defect #2: Negative Remaining Days Boundary**
   - *Description:* When a change date fell outside the active period bounds (e.g. before start or after end), the proration calculation produced negative or exceeding remaining days.
   - *Resolution:* Added clamping logic to bound `remainingDays` strictly between `0` and `totalDays`.
3. **Defect #3: Leftover Residual Cent Discrepancy**
   - *Description:* Multi-line proration (e.g., multiple seat upgrades) occasionally accumulated a 1-cent residual due to independent rounding per line.
   - *Resolution:* Verified sum consistency per decision 0001 (explicit adjustment line if residual exists).
