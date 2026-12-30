# Public API

## createNeonPostgresAdapter

Kind: `value`
Module: `src/features/postgres/createNeonPostgresAdapter.ts`
Source: `src/features/postgres/createNeonPostgresAdapter.ts:7:14`

Creates a Worker-compatible PostgreSQL adapter through Neon's official serverless driver.

### Signatures

- `(config: PostgresAdapterConfig) => PostgresAdapter`
  - config: `PostgresAdapterConfig`
  - returns: `PostgresAdapter`

## createNeonPostgresRequestBudget

Kind: `value`
Module: `src/features/postgres/budget/createNeonPostgresRequestBudget.ts`
Source: `src/features/postgres/budget/createNeonPostgresRequestBudget.ts:7:14`

Create a durable atomic request budget through Neon's Worker-compatible serverless driver.

### Signatures

- `(config: PostgresRequestBudgetConfig) => PostgresRequestBudget`
  - config: `PostgresRequestBudgetConfig`
  - returns: `PostgresRequestBudget`

## createPostgresAdapter

Kind: `value`
Module: `src/features/postgres/createPostgresAdapter.ts`
Source: `src/features/postgres/createPostgresAdapter.ts:7:14`

Creates a provider-neutral PostgreSQL adapter from a standard connection string.

### Signatures

- `(config: PostgresAdapterConfig) => PostgresAdapter`
  - config: `PostgresAdapterConfig`
  - returns: `PostgresAdapter`

## createPostgresRequestBudget

Kind: `value`
Module: `src/features/postgres/budget/createPostgresRequestBudget.ts`
Source: `src/features/postgres/budget/createPostgresRequestBudget.ts:7:14`

Create a durable atomic request budget on a standard PostgreSQL connection.

### Signatures

- `(config: PostgresRequestBudgetConfig) => PostgresRequestBudget`
  - config: `PostgresRequestBudgetConfig`
  - returns: `PostgresRequestBudget`

## PostgresAdapter

Kind: `unknown`
Module: `src/features/postgres/types.ts`
Source: `src/features/postgres/types.ts:11:1`

## PostgresAdapterConfig

Kind: `type`
Module: `src/features/postgres/types.ts`
Source: `src/features/postgres/types.ts:3:1`

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| connectionString | property | `string` | yes |  |

## PostgresAdapterLifecycle

Kind: `type`
Module: `src/features/postgres/types.ts`
Source: `src/features/postgres/types.ts:7:1`

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| close | method | `() => Promise<void>` | yes |  |

## PostgresRequestBudget

Kind: `type`
Module: `src/features/postgres/budget/types.ts`
Source: `src/features/postgres/budget/types.ts:36:1`

Durable admission shared across callers, processes and runtime isolates.

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| close | method | `() => Promise<void>` | yes |  |
| ensureSchemaAsync | method | `() => Promise<void>` | yes |  |
| reserveAsync | method | `(input: PostgresRequestBudgetInput) => Promise<PostgresRequestReservation \| undefined>` | yes |  |

## PostgresRequestBudgetConfig

Kind: `type`
Module: `src/features/postgres/budget/types.ts`
Source: `src/features/postgres/budget/types.ts:2:1`

Configure a durable, atomic PostgreSQL request budget.

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| connectionString | property | `string` | yes |  |
| limit | property | `number` | yes |  |
| minIntervalMs | property | `number` | no |  |
| tableName | property | `string` | no |  |
| timeoutMs | property | `number` | no |  |
| windowMs | property | `number` | no |  |

## PostgresRequestBudgetInput

Kind: `type`
Module: `src/features/postgres/budget/types.ts`
Source: `src/features/postgres/budget/types.ts:20:1`

Identify the budget a request draws from; structurally compatible with the API admission port.

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| operation | property | `{ readonly apiId: string; }` | yes |  |
| scope | property | `{ readonly appId: string; readonly projectId: string; readonly environment: string; }` | yes |  |

## PostgresRequestReservation

Kind: `type`
Module: `src/features/postgres/budget/types.ts`
Source: `src/features/postgres/budget/types.ts:30:1`

One admitted execution; it holds the key's single-flight lease until released and never refunds the attempt.

### Members

| Name | Kind | Type | Required | Description |
| --- | --- | --- | --- | --- |
| releaseAsync | method | `() => Promise<void>` | yes |  |
| signal | property | `AbortSignal` | yes |  |
