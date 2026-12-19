# 0012 — OpenAPI source

## Context
API contract v1 is a deliverable. The contract, the
SDK, and the running routes must not drift apart.

## Options
- Hand-write OpenAPI YAML as the source of truth.
- Generate OpenAPI from route schemas (Zod) and generate the SDK from the YAML.

## Decision
Route schemas are Zod via `@hono/zod-openapi`. The OpenAPI YAML is generated from
those schemas and committed. Kubb v5 (MIT) generates the SDK into
`packages/contracts/generated`, also committed. CI fails if regeneration differs
from what is committed. Never hand-edit the YAML or the generated SDK.

## Cost to change later
Low: generators are swappable.
