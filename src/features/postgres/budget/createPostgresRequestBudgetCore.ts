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
  const { windowMs } = config;
  if (windowMs !== undefined && (!Number.isInteger(windowMs) || windowMs < 1))
    throw new Error('Request budget windowMs must be a positive integer.');
  const table = validatePostgresIdentifier(config.tableName ?? DEFAULT_TABLE);
  return {
    ensureSchemaAsync: async () => {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${table} (budget_key text PRIMARY KEY, used integer NOT NULL CHECK (used >= 0), last_admitted_at timestamptz NOT NULL, last_settled_at timestamptz, lease_token text, updated_at timestamptz NOT NULL DEFAULT now())`,
      );
      // Only windowed budgets need the column; rows written without it stay valid and are kept.
      if (windowMs !== undefined)
        await pool.query(
          `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS window_started_at timestamptz`,
        );
    },
    reserveAsync: async (input) => {
      const key = budgetKey(input);
      const leaseToken = crypto.randomUUID();
      // One statement: the row lock serializes concurrent admissions across processes and
      // isolates. The guard admits only below the limit, with no lease (single flight) and
      // after the minimum spacing from both the previous admission and the previous settled
      // execution. A lease is never expired automatically: an execution that may still be
      // running upstream keeps the key closed until its holder releases it or an operator
      // clears it, also across a window rollover. All time comparisons use the database clock.
      const values = [key, config.limit, leaseToken, minIntervalMs];
      const admitted = await pool.query<{ readonly used: number }>(
        createAdmissionStatement(table, windowMs !== undefined),
        windowMs === undefined ? values : [...values, windowMs],
      );
      if (admitted.rows.length === 0) return undefined;
      if (admitted.rows.length !== 1) throw new Error('Request budget admission is uncertain.');
      return createReservation({ pool, table, key, leaseToken, timeoutMs });
    },
    close: () => pool.end(),
  };
};

/***
 * Build the guarded upsert of a lifetime or windowed budget. A windowed budget restarts its count
 * once the window has elapsed; a row without a window start counts from its last admission.
 */
const createAdmissionStatement = (table: string, windowed: boolean): string => {
  const windowStart = 'COALESCE(budget.window_started_at, budget.last_admitted_at)';
  const expired = `${windowStart} <= now() - ($5::integer * interval '1 millisecond')`;
  const column = windowed ? ', window_started_at' : '';
  const value = windowed ? ', now()' : '';
  const used = windowed
    ? `CASE WHEN ${expired} THEN 1 ELSE budget.used + 1 END`
    : 'budget.used + 1';
  const rollover = windowed
    ? `, window_started_at = CASE WHEN ${expired} THEN now() ELSE ${windowStart} END`
    : '';
  const available = windowed ? `(budget.used < $2 OR ${expired})` : 'budget.used < $2';
  return `INSERT INTO ${table} AS budget (budget_key, used, last_admitted_at, lease_token${column}) VALUES ($1, 1, now(), $3::text${value}) ON CONFLICT (budget_key) DO UPDATE SET used = ${used}${rollover}, last_admitted_at = now(), lease_token = $3::text, updated_at = now() WHERE ${available} AND budget.lease_token IS NULL AND budget.last_admitted_at <= now() - ($4::integer * interval '1 millisecond') AND (budget.last_settled_at IS NULL OR budget.last_settled_at <= now() - ($4::integer * interval '1 millisecond')) RETURNING used`;
};

/*** Derive the stable budget key from the verified scope and the external API. */
const budgetKey = (input: PostgresRequestBudgetInput): string =>
  JSON.stringify([
    input.scope.appId,
    input.scope.projectId,
    input.scope.environment,
    input.operation.apiId,
  ]);

/*** Bound one admitted execution and free its lease only once it has settled; attempts are never refunded, and an unsettled lease never expires. */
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
      // Only the lease holder frees the key and stamps the settlement that spacing is measured
      // from. A failed or unmatched release keeps the key closed until manual recovery.
      const released = await input.pool.query<{ readonly used: number }>(
        `UPDATE ${input.table} SET lease_token = NULL, last_settled_at = now(), updated_at = now() WHERE budget_key = $1 AND lease_token = $2 RETURNING used`,
        [input.key, input.leaseToken],
      );
      if (released.rows.length !== 1)
        throw new Error('Request budget lease could not be released.');
    },
  };
};
