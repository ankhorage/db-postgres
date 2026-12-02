---
'@ankhorage/db-postgres': minor
---

Add a Worker-compatible Neon PostgreSQL adapter.

Add a durable PostgreSQL request budget (`createPostgresRequestBudget` and `createNeonPostgresRequestBudget`) whose single guarded upsert admits at most the configured number of requests per key, one concurrent execution and one admission per second across callers, processes and Worker isolates. A reservation keeps the key's lease until it is released after execution settles, never refunds the attempt, and fails closed when admission or release cannot be confirmed. The default acceptance timeout is 15 seconds.
