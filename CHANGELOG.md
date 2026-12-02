# Changelog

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
