---
'@ankhorage/db-postgres': patch
---

Report a collection as `incompatible` when the existing table has an undeclared NOT NULL column without a default or database-generated value, since such a column makes declarative inserts fail. Schema introspection now reads identity and generated columns.
