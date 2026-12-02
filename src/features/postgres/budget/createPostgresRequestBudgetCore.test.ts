import { describe, expect, it } from 'bun:test';

import type { PostgresPoolPort } from '../adapters/ports.js';
import { createPostgresRequestBudgetCore } from './createPostgresRequestBudgetCore.js';

const input = {
  scope: { appId: 'zefix', projectId: 'zefix', environment: 'production' },
  operation: { apiId: 'zefix-api' },
};

/*** Emulate PostgreSQL's row-locked upsert so admission counting is deterministic. */
function createFakePool(statements: string[] = []) {
  const used = new Map<string, number>();
  const pool: PostgresPoolPort = {
    query: <TRecord extends object>(text: string, values?: readonly unknown[]) => {
      statements.push(text);
      if (!text.startsWith('INSERT')) return Promise.resolve({ rows: [] as TRecord[] });
      const [key, limit] = values as [string, number];
      const current = used.get(key) ?? 0;
      if (current >= limit) return Promise.resolve({ rows: [] as TRecord[] });
      used.set(key, current + 1);
      return Promise.resolve({ rows: [{ used: current + 1 }] as unknown as TRecord[] });
    },
    connect: () => Promise.reject(new Error('not used')),
    end: () => Promise.resolve(),
  };
  return { pool, used };
}

describe('atomic PostgreSQL request budget', () => {
  it('admits exactly the limit across concurrent callers', async () => {
    const { pool } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const results = await Promise.all(Array.from({ length: 25 }, () => budget.reserveAsync(input)));
    expect(results.filter((reservation) => reservation !== undefined)).toHaveLength(10);
  });

  it('never refunds an attempt on release and keeps budgets separate per scope and API', async () => {
    const { pool } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 1 });
    const first = await budget.reserveAsync(input);
    await first?.releaseAsync();
    expect(await budget.reserveAsync(input)).toBeUndefined();
    const other = await budget.reserveAsync({ ...input, scope: { ...input.scope, appId: 'x' } });
    await other?.releaseAsync();
    expect(other).toBeDefined();
  });

  it('uses one guarded upsert statement for admission', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool(statements).pool, { limit: 3 });
    await (await budget.reserveAsync(input))?.releaseAsync();
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('ON CONFLICT (budget_key) DO UPDATE');
    expect(statements[0]).toContain('WHERE budget.used < $2');
  });

  it('aborts an admitted execution after the timeout and clears the timer on release', async () => {
    const budget = createPostgresRequestBudgetCore(createFakePool().pool, {
      limit: 2,
      timeoutMs: 5,
    });
    const slow = await budget.reserveAsync(input);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slow?.signal.aborted).toBe(true);
    const fast = await budget.reserveAsync(input);
    await fast?.releaseAsync();
    expect(fast?.signal.aborted).toBe(false);
  });

  it('creates the schema only on explicit request and rejects invalid configuration', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool(statements).pool, { limit: 1 });
    expect(statements).toHaveLength(0);
    await budget.ensureSchemaAsync();
    expect(statements[0]).toContain('CREATE TABLE IF NOT EXISTS "ankhorage_request_budget"');
    const { pool } = createFakePool();
    expect(() => createPostgresRequestBudgetCore(pool, { limit: 0 })).toThrow();
    expect(() =>
      createPostgresRequestBudgetCore(pool, { limit: 1, tableName: 'a;drop' }),
    ).toThrow();
  });
});
