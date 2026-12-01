/** Public PostgreSQL adapter API for `@ankhorage/contracts/db`. */
export { createNeonPostgresAdapter } from './features/postgres/createNeonPostgresAdapter.js';
export { createPostgresAdapter } from './features/postgres/createPostgresAdapter.js';
export type {
  PostgresAdapter,
  PostgresAdapterConfig,
  PostgresAdapterLifecycle,
} from './features/postgres/types.js';
