import type { PostgresPoolPort } from '../adapters/ports.js';
import { validatePostgresIdentifier } from '../utils/validatePostgresIdentifier.js';
import type {
  PostgresRequestBudget,
  PostgresRequestBudgetConfig,
  PostgresRequestBudgetInput,
  PostgresRequestReservation,
} from './types.js';

const DEFAULT_TABLE = 'ankhorage_request_budget';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MIN_INTERVAL_MS = 1_000;
/** Crash safety margin: a lease outlives the abort window so a live execution never loses it. */
const LEASE_GRACE_MS = 5_000;

/*** Compose the budget over a PostgreSQL pool port with one atomic guarded upsert per admission. */
export const createPostgresRequestBudgetCore = (
  pool: PostgresPoolPort,
  config: Omit<PostgresRequestBudgetConfig, 'connectionString'>,
): PostgresRequestBudget => {
  if (!Number.isInteger(config.limit) || config.limit < 1)
    throw new Error('Request budget limit must be a positive integer.');
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1)
    throw new Error('Request budget timeoutMs must be a positive integer.');
  const minIntervalMs = config.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  if (!Number.isInteger(minIntervalMs) || minIntervalMs < 0)
    throw new Error('Request budget minIntervalMs must be a non-negative integer.');
  const table = validatePostgresIdentifier(config.tableName ?? DEFAULT_TABLE);
  return {
    ensureSchemaAsync: async () => {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${table} (budget_key text PRIMARY KEY, used integer NOT NULL CHECK (used >= 0), last_admitted_at timestamptz NOT NULL, lease_token text, lease_expires_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now())`,
      );
    },
    reserveAsync: async (input) => {
      const key = budgetKey(input);
      const leaseToken = crypto.randomUUID();
      // One statement: the row lock serializes concurrent admissions across processes and
      // isolates. The guard admits only below the limit, with no live lease (single flight)
      // and after the minimum spacing. All time comparisons use the database clock.
      const admitted = await pool.query<{ readonly used: number }>(
        `INSERT INTO ${table} AS budget (budget_key, used, last_admitted_at, lease_token, lease_expires_at) VALUES ($1, 1, now(), $3::text, now() + ($4::integer * interval '1 millisecond')) ON CONFLICT (budget_key) DO UPDATE SET used = budget.used + 1, last_admitted_at = now(), lease_token = $3::text, lease_expires_at = now() + ($4::integer * interval '1 millisecond'), updated_at = now() WHERE budget.used < $2 AND (budget.lease_expires_at IS NULL OR budget.lease_expires_at <= now()) AND budget.last_admitted_at <= now() - ($5::integer * interval '1 millisecond') RETURNING used`,
        [key, config.limit, leaseToken, timeoutMs + LEASE_GRACE_MS, minIntervalMs],
      );
      if (admitted.rows.length === 0) return undefined;
      if (admitted.rows.length !== 1) throw new Error('Request budget admission is uncertain.');
      return createReservation({ pool, table, key, leaseToken, timeoutMs });
    },
    close: () => pool.end(),
  };
};

/*** Derive the stable budget key from the verified scope and the external API. */
const budgetKey = (input: PostgresRequestBudgetInput): string =>
  JSON.stringify([
    input.scope.appId,
    input.scope.projectId,
    input.scope.environment,
    input.operation.apiId,
  ]);

/*** Bound one admitted execution and free its lease only once it has settled; attempts are never refunded. */
const createReservation = (input: {
  readonly pool: PostgresPoolPort;
  readonly table: string;
  readonly key: string;
  readonly leaseToken: string;
  readonly timeoutMs: number;
}): PostgresRequestReservation => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  return {
    signal: controller.signal,
    releaseAsync: async () => {
      clearTimeout(timer);
      // Only the lease holder frees the key. A failed or unmatched release leaves the lease
      // to expire on its own, which keeps the key closed (fail closed on uncertain state).
      const released = await input.pool.query<{ readonly used: number }>(
        `UPDATE ${input.table} SET lease_token = NULL, lease_expires_at = NULL, updated_at = now() WHERE budget_key = $1 AND lease_token = $2 RETURNING used`,
        [input.key, input.leaseToken],
      );
      if (released.rows.length !== 1)
        throw new Error('Request budget lease could not be released.');
    },
  };
};
