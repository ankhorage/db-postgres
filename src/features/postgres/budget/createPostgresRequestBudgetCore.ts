import type { PostgresPoolPort } from '../adapters/ports.js';
import { validatePostgresIdentifier } from '../utils/validatePostgresIdentifier.js';
import type {
  PostgresRequestBudget,
  PostgresRequestBudgetConfig,
  PostgresRequestBudgetInput,
  PostgresRequestReservation,
} from './types.js';

const DEFAULT_TABLE = 'ankhorage_request_budget';
const DEFAULT_TIMEOUT_MS = 10_000;

/*** Compose the budget over a PostgreSQL pool port with one atomic upsert per admission. */
export const createPostgresRequestBudgetCore = (
  pool: PostgresPoolPort,
  config: Omit<PostgresRequestBudgetConfig, 'connectionString'>,
): PostgresRequestBudget => {
  if (!Number.isInteger(config.limit) || config.limit < 1)
    throw new Error('Request budget limit must be a positive integer.');
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1)
    throw new Error('Request budget timeoutMs must be a positive integer.');
  const table = validatePostgresIdentifier(config.tableName ?? DEFAULT_TABLE);
  return {
    ensureSchemaAsync: async () => {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${table} (budget_key text PRIMARY KEY, used integer NOT NULL CHECK (used >= 0), updated_at timestamptz NOT NULL DEFAULT now())`,
      );
    },
    reserveAsync: async (input) => {
      // One statement: the row lock serializes concurrent admissions, and the WHERE guard
      // prevents any increment past the limit, so the cap holds across processes and isolates.
      const admitted = await pool.query<{ readonly used: number }>(
        `INSERT INTO ${table} AS budget (budget_key, used) VALUES ($1, 1) ON CONFLICT (budget_key) DO UPDATE SET used = budget.used + 1, updated_at = now() WHERE budget.used < $2 RETURNING used`,
        [budgetKey(input), config.limit],
      );
      return admitted.rows.length === 1 ? createReservation(timeoutMs) : undefined;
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

/*** Bound one admitted execution; release only clears the timer because attempts are never refunded. */
const createReservation = (timeoutMs: number): PostgresRequestReservation => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    releaseAsync: () => {
      clearTimeout(timer);
      return Promise.resolve();
    },
  };
};
