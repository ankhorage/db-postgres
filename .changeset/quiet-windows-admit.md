---
'@ankhorage/db-postgres': minor
---

Add optional time-window admission to the PostgreSQL request budget through `windowMs`. Budgets without it keep lifetime semantics; windowed budgets add one nullable column and keep existing rows and leases.
