---
'@ankhorage/db-postgres': minor
---

Add a Worker-compatible Neon PostgreSQL adapter.

Add a durable PostgreSQL request budget (`createPostgresRequestBudget` and `createNeonPostgresRequestBudget`) whose single guarded upsert admits at most the configured number of requests per key, one concurrent execution and one second of spacing between admissions and from the previous settled execution across callers, processes and Worker isolates. A reservation keeps the key's lease until it is released after execution settles, never refunds the attempt, and fails closed when admission or release cannot be confirmed. A lease never expires automatically: an uncertain or unreleased execution keeps its key closed until an operator clears `lease_token`. The default acceptance timeout is 15 seconds.
