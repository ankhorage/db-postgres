# Changelog

## 0.4.0

### Minor Changes

- 92f3e56: Add optional time-window admission to the PostgreSQL request budget through `windowMs`. Budgets without it keep lifetime semantics; windowed budgets add one nullable column and keep existing rows and leases.

## 0.3.1

### Patch Changes

- bc5cb7b: Report a collection as `incompatible` when the existing table has an undeclared NOT NULL column without a default or database-generated value, since such a column makes declarative inserts fail. Schema introspection now reads identity and generated columns.

## 0.3.0

### Minor Changes

- 0063a37: `createCollection` now reports the verified `DbAdminResult.provisioning` outcome from `@ankhorage/contracts` 29.9.0 for both the PostgreSQL and Neon adapters. The adapter introspects the PostgreSQL catalog and returns `created` (table absent, created, and verified), `compatible` or `incompatible` (existing table compared, never altered; a live-verified `compatible` result reports `executed: true` although no DDL ran), or `failed` (inspection, creation, or verification failed). Generated SQL stays `executed: false` and, like invalid definitions, carries no `provisioning` status. Requires `@ankhorage/contracts` `^29.9.0`.

## 0.2.0

### Minor Changes

- 5d1e0dd: Add a Worker-compatible Neon PostgreSQL adapter.

  Add a durable PostgreSQL request budget (`createPostgresRequestBudget` and `createNeonPostgresRequestBudget`) whose single guarded upsert admits at most the configured number of requests per key, one concurrent execution and one second of spacing between admissions and from the previous settled execution across callers, processes and Worker isolates. A reservation keeps the key's lease until it is released after execution settles, never refunds the attempt, and fails closed when admission or release cannot be confirmed. A lease never expires automatically: an uncertain or unreleased execution keeps its key closed until an operator clears `lease_token`. The default acceptance timeout is 15 seconds.

## 0.1.3

### Patch Changes

- ff568bd: Synchronize managed workflows through the current published Devtools API.

## 0.1.2

### Patch Changes

- 835d14f: Add canonical repository metadata for package discovery and documentation.

## 0.1.1

### Patch Changes

- c4e6f38: Add lifecycle-safe PostgreSQL database adapter operations and the current Ankhorage repository baseline.

All notable changes to this package are documented in this file.
