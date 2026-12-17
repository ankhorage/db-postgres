---
'@ankhorage/db-postgres': minor
---

`createCollection` now reports the verified `DbAdminResult.provisioning` outcome from `@ankhorage/contracts` 29.9.0 for both the PostgreSQL and Neon adapters. The adapter introspects the PostgreSQL catalog and returns `created` (table absent, created, and verified), `compatible` or `incompatible` (existing table compared, never altered; a live-verified `compatible` result reports `executed: true` although no DDL ran), or `failed` (inspection, creation, or verification failed). Generated SQL stays `executed: false` and, like invalid definitions, carries no `provisioning` status. Requires `@ankhorage/contracts` `^29.9.0`.
