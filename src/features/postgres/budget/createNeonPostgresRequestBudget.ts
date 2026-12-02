import { Pool } from '@neondatabase/serverless';

import { createPostgresRequestBudgetCore } from './createPostgresRequestBudgetCore.js';
import type { PostgresRequestBudget, PostgresRequestBudgetConfig } from './types.js';

/*** Create a durable atomic request budget through Neon's Worker-compatible serverless driver. */
export const createNeonPostgresRequestBudget = (
  config: PostgresRequestBudgetConfig,
): PostgresRequestBudget => {
  if (config.connectionString.trim().length === 0)
    throw new Error('PostgreSQL connectionString must not be empty.');
  const pool = new Pool({ connectionString: config.connectionString });
  return createPostgresRequestBudgetCore(
    {
      query: async <TRecord extends object>(text: string, values?: readonly unknown[]) =>
        pool.query<TRecord>(text, values ? [...values] : []),
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async <TRecord extends object>(text: string, values?: readonly unknown[]) =>
            client.query<TRecord>(text, values ? [...values] : []),
          release: () => client.release(),
        };
      },
      end: async () => pool.end(),
    },
    config,
  );
};
