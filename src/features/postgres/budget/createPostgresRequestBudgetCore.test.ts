import { describe, expect, it } from 'bun:test';

import type { PostgresPoolPort } from '../adapters/ports.js';
import { createPostgresRequestBudgetCore } from './createPostgresRequestBudgetCore.js';

const input = {
  scope: { appId: 'zefix', projectId: 'zefix', environment: 'production' },
  operation: { apiId: 'zefix-api' },
};

interface BudgetRow {
  used: number;
  lastAdmittedAt: number;
  lastSettledAt: number | undefined;
  leaseToken: string | undefined;
}

/*** Capture the rejection of an operation that must fail closed. */
async function rejectionOf(run: () => Promise<unknown> | undefined): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

/*** Emulate PostgreSQL's row-locked guarded upsert and lease release with a controllable clock. */
function createFakePool(options: { statements?: string[]; failRelease?: boolean } = {}) {
  const rows = new Map<string, BudgetRow>();
  const clock = { now: 1_000_000 };
  const pool: PostgresPoolPort = {
    query: <TRecord extends object>(text: string, values?: readonly unknown[]) => {
      options.statements?.push(text);
      const empty = Promise.resolve({ rows: [] as TRecord[] });
      if (text.startsWith('INSERT')) {
        const [key, limit, token, intervalMs] = values as [string, number, string, number];
        const row = rows.get(key);
        const admit = () => {
          rows.set(key, {
            used: (row?.used ?? 0) + 1,
            lastAdmittedAt: clock.now,
            lastSettledAt: row?.lastSettledAt,
            leaseToken: token,
          });
          return Promise.resolve({
            rows: [{ used: (row?.used ?? 0) + 1 }] as unknown as TRecord[],
          });
        };
        if (row === undefined) return admit();
        const leaseFree = row.leaseToken === undefined;
        const spaced =
          row.lastAdmittedAt <= clock.now - intervalMs &&
          (row.lastSettledAt === undefined || row.lastSettledAt <= clock.now - intervalMs);
        return row.used < limit && leaseFree && spaced ? admit() : empty;
      }
      if (text.startsWith('UPDATE')) {
        if (options.failRelease === true) return Promise.reject(new Error('connection lost'));
        const [key, token] = values as [string, string];
        const row = rows.get(key);
        if (row?.leaseToken !== token) return empty;
        rows.set(key, { ...row, leaseToken: undefined, lastSettledAt: clock.now });
        return Promise.resolve({ rows: [{ used: row.used }] as unknown as TRecord[] });
      }
      return empty;
    },
    connect: () => Promise.reject(new Error('not used')),
    end: () => Promise.resolve(),
  };
  return { pool, clock, rows };
}

describe('durable PostgreSQL request budget', () => {
  it('admits one concurrent caller of many simultaneous requests', async () => {
    const { pool } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const results = await Promise.all(Array.from({ length: 25 }, () => budget.reserveAsync(input)));
    expect(results.filter((reservation) => reservation !== undefined)).toHaveLength(1);
  });

  it('keeps the key closed until the reservation is released', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const first = await budget.reserveAsync(input);
    clock.now += 5_000;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    await first?.releaseAsync();
    clock.now += 1_000;
    expect(await budget.reserveAsync(input)).toBeDefined();
  });

  it('enforces one admission per second after release', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    await (await budget.reserveAsync(input))?.releaseAsync();
    clock.now += 999;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    clock.now += 1;
    expect(await budget.reserveAsync(input)).toBeDefined();
  });

  it('admits at most the limit in total and never refunds on release', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const admitted = [];
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const reservation = await budget.reserveAsync(input);
      if (reservation !== undefined) admitted.push(reservation);
      await reservation?.releaseAsync();
      clock.now += 1_000;
    }
    expect(admitted).toHaveLength(10);
  });
});

describe('request budget isolation and statement shape', () => {
  it('keeps budgets separate per scope and API', async () => {
    const { pool } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 1 });
    expect(await budget.reserveAsync(input)).toBeDefined();
    const other = await budget.reserveAsync({ ...input, scope: { ...input.scope, appId: 'x' } });
    expect(other).toBeDefined();
  });

  it('uses one guarded upsert statement for admission', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool({ statements }).pool, {
      limit: 3,
    });
    await budget.reserveAsync(input);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('ON CONFLICT (budget_key) DO UPDATE');
    expect(statements[0]).toContain('budget.used < $2');
    expect(statements[0]).toContain('budget.lease_token IS NULL');
    expect(statements[0]).not.toContain('lease_expires_at');
    expect(statements[0]).toContain('budget.last_admitted_at <= now() -');
    expect(statements[0]).toContain('budget.last_settled_at <= now() -');
  });
});

describe('request budget fail-closed behavior', () => {
  it('keeps the key closed after an unconfirmed release or expired window until manual recovery', async () => {
    const { pool, clock, rows } = createFakePool({ failRelease: true });
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10, timeoutMs: 15_000 });
    const reservation = await budget.reserveAsync(input);
    expect(await rejectionOf(() => reservation?.releaseAsync())).toBeInstanceOf(Error);
    // No elapsed time, however long, frees an uncertain lease and permits a concurrent request.
    clock.now += 24 * 60 * 60 * 1_000;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    rows.forEach((row) => {
      row.leaseToken = undefined;
    });
    clock.now += 1_000;
    expect(await budget.reserveAsync(input)).toBeDefined();
  });

  it('spaces the next outbound execution from the previous settlement, not only its admission', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const first = await budget.reserveAsync(input);
    clock.now += 10_000;
    await first?.releaseAsync();
    expect(await budget.reserveAsync(input)).toBeUndefined();
    clock.now += 999;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    clock.now += 1;
    expect(await budget.reserveAsync(input)).toBeDefined();
  });

  it('rejects an unmatched release and a failing admission instead of admitting', async () => {
    const { pool, rows } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 10 });
    const reservation = await budget.reserveAsync(input);
    rows.forEach((row) => {
      row.leaseToken = 'other';
    });
    expect(await rejectionOf(() => reservation?.releaseAsync())).toBeInstanceOf(Error);
    const broken = createPostgresRequestBudgetCore(
      { ...pool, query: () => Promise.reject(new Error('down')) },
      { limit: 1 },
    );
    expect(await rejectionOf(() => broken.reserveAsync(input))).toBeInstanceOf(Error);
  });
});

describe('request budget timeout and configuration', () => {
  it('aborts after the fifteen second default window and clears the timer on release', async () => {
    const { pool } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { limit: 2, timeoutMs: 5 });
    const slow = await budget.reserveAsync(input);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slow?.signal.aborted).toBe(true);
    const defaults = createPostgresRequestBudgetCore(createFakePool().pool, { limit: 2 });
    const reservation = await defaults.reserveAsync(input);
    await reservation?.releaseAsync();
    expect(reservation?.signal.aborted).toBe(false);
  });

  it('creates the schema only on explicit request and rejects invalid configuration', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool({ statements }).pool, {
      limit: 1,
    });
    expect(statements).toHaveLength(0);
    await budget.ensureSchemaAsync();
    expect(statements[0]).toContain('CREATE TABLE IF NOT EXISTS "ankhorage_request_budget"');
    expect(statements[0]).toContain('last_settled_at');
    expect(statements[0]).not.toContain('lease_expires_at');
    const { pool } = createFakePool();
    expect(() => createPostgresRequestBudgetCore(pool, { limit: 0 })).toThrow();
    expect(() => createPostgresRequestBudgetCore(pool, { limit: 1, minIntervalMs: -1 })).toThrow();
    expect(() =>
      createPostgresRequestBudgetCore(pool, { limit: 1, tableName: 'a;drop' }),
    ).toThrow();
  });
});
