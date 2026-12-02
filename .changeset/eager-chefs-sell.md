---
'@ankhorage/db-postgres': minor
---

Add a Worker-compatible Neon PostgreSQL adapter.

Add a durable, atomic PostgreSQL request budget (`createPostgresRequestBudget` and `createNeonPostgresRequestBudget`) whose single guarded upsert admits at most the configured number of requests across callers, processes and Worker isolates.
