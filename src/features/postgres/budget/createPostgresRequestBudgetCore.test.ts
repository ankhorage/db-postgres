import { describe, expect, it } from 'bun:test';

import type { PostgresPoolPort } from '../adapters/ports.js';
import { createPostgresRequestBudgetCore } from './createPostgresRequestBudgetCore.js';
import type { PostgresRequestBudget } from './types.js';

const input = {
  scope: { appId: 'zefix', projectId: 'zefix', environment: 'production' },
  operation: { apiId: 'zefix-api' },
};

interface BudgetRow {
  used: number;
  lastAdmittedAt: number;
  lastSettledAt: number | undefined;
  leaseToken: string | undefined;
  windowStartedAt?: number | undefined;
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

interface FakeState {
  readonly rows: Map<string, BudgetRow>;
  readonly clock: { now: number };
}

/*** Emulate the row-locked guarded upsert, including the optional window rollover. */
function emulateAdmission(state: FakeState, values: readonly unknown[]): readonly object[] {
  const [key, limit, token, intervalMs, windowMs] = values as [
    string,
    number,
    string,
    number,
    number | undefined,
  ];
  const { now } = state.clock;
  const row = state.rows.get(key);
  const windowStart = resolveWindowStart(row, now);
  const expired = windowMs !== undefined && row !== undefined && windowStart <= now - windowMs;
  if (row !== undefined && !isAdmissible(row, { now, intervalMs, limit, expired })) return [];
  const used = expired ? 1 : (row?.used ?? 0) + 1;
  const nextWindowStart = expired ? now : windowStart;
  state.rows.set(key, {
    used,
    windowStartedAt: windowMs === undefined ? row?.windowStartedAt : nextWindowStart,
    lastAdmittedAt: now,
    lastSettledAt: row?.lastSettledAt,
    leaseToken: token,
  });
  return [{ used }];
}

/*** Mirror the window start of a row, counting a row without one from its last admission. */
function resolveWindowStart(row: BudgetRow | undefined, now: number): number {
  return row?.windowStartedAt ?? row?.lastAdmittedAt ?? now;
}

/*** Mirror the guard of the conflict update: budget left, no lease and both spacings elapsed. */
function isAdmissible(
  row: BudgetRow,
  guard: { now: number; intervalMs: number; limit: number; expired: boolean },
): boolean {
  const before = guard.now - guard.intervalMs;
  return (
    (row.used < guard.limit || guard.expired) &&
    row.leaseToken === undefined &&
    row.lastAdmittedAt <= before &&
    (row.lastSettledAt === undefined || row.lastSettledAt <= before)
  );
}

/*** Emulate the lease-holder-only release. */
function emulateRelease(state: FakeState, values: readonly unknown[]): readonly object[] {
  const [key, token] = values as [string, string];
  const row = state.rows.get(key);
  if (row?.leaseToken !== token) return [];
  state.rows.set(key, { ...row, leaseToken: undefined, lastSettledAt: state.clock.now });
  return [{ used: row.used }];
}

/*** Emulate the PostgreSQL pool with a controllable clock. */
function createFakePool(options: { statements?: string[]; failRelease?: boolean } = {}) {
  const state: FakeState = { rows: new Map(), clock: { now: 1_000_000 } };
  const pool: PostgresPoolPort = {
    query: <TRecord extends object>(text: string, values: readonly unknown[] = []) => {
      options.statements?.push(text);
      if (text.startsWith('UPDATE') && options.failRelease === true)
        return Promise.reject(new Error('connection lost'));
      const emulate = text.startsWith('INSERT')
        ? emulateAdmission
        : text.startsWith('UPDATE')
          ? emulateRelease
          : undefined;
      return Promise.resolve({ rows: (emulate?.(state, values) ?? []) as TRecord[] });
    },
    connect: () => Promise.reject(new Error('not used')),
    end: () => Promise.resolve(),
  };
  return { pool, clock: state.clock, rows: state.rows };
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

const windowed = { limit: 30, windowMs: 60_000, minIntervalMs: 2_000, timeoutMs: 15_000 };

/*** Admit and settle one request every two seconds, returning how many were admitted. */
async function spendAsync(
  budget: PostgresRequestBudget,
  clock: { now: number },
  attempts: number,
): Promise<number> {
  if (attempts === 0) return 0;
  const reservation = await budget.reserveAsync(input);
  await reservation?.releaseAsync();
  clock.now += 2_000;
  return Number(reservation !== undefined) + (await spendAsync(budget, clock, attempts - 1));
}

describe('request budget time window', () => {
  it('admits at most the limit per window', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { ...windowed, limit: 3 });
    expect(await spendAsync(budget, clock, 10)).toBe(3);
  });

  it('opens a new window exactly when the previous one elapses', async () => {
    const { pool, clock } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, { ...windowed, limit: 3 });
    await spendAsync(budget, clock, 3);
    clock.now += 60_000 - 6_000 - 1;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    clock.now += 1;
    expect(await spendAsync(budget, clock, 10)).toBe(3);
  });

  it('keeps an active lease across a window rollover', async () => {
    const { pool, clock, rows } = createFakePool();
    const budget = createPostgresRequestBudgetCore(pool, windowed);
    const held = await budget.reserveAsync(input);
    const lease = [...rows.values()][0]?.leaseToken;
    clock.now += 24 * 60 * 60 * 1_000;
    expect(await budget.reserveAsync(input)).toBeUndefined();
    expect([...rows.values()][0]?.leaseToken).toBe(lease);
    await held?.releaseAsync();
    clock.now += 2_000;
    expect(await budget.reserveAsync(input)).toBeDefined();
  });

  it('rolls over a row exhausted as a lifetime budget without deleting it', async () => {
    const { pool, clock, rows } = createFakePool();
    const lifetime = createPostgresRequestBudgetCore(pool, { limit: 10, minIntervalMs: 2_000 });
    expect(await spendAsync(lifetime, clock, 15)).toBe(10);
    const budget = createPostgresRequestBudgetCore(pool, { ...windowed, limit: 10 });
    expect(await budget.reserveAsync(input)).toBeUndefined();
    clock.now += 60_000;
    expect(await budget.reserveAsync(input)).toBeDefined();
    expect([...rows.values()].map((row) => row.used)).toEqual([1]);
  });
});

describe('request budget window compatibility', () => {
  it('leaves lifetime statements and schema without a window', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool({ statements }).pool, {
      limit: 1,
    });
    await budget.ensureSchemaAsync();
    await budget.reserveAsync(input);
    expect(statements).toHaveLength(2);
    expect(statements.join(' ')).not.toContain('window_started_at');
  });

  it('adds the window column additively and decides the window on the database clock', async () => {
    const statements: string[] = [];
    const budget = createPostgresRequestBudgetCore(createFakePool({ statements }).pool, windowed);
    await budget.ensureSchemaAsync();
    await budget.reserveAsync(input);
    expect(statements[1]).toContain('ADD COLUMN IF NOT EXISTS window_started_at timestamptz');
    expect(statements[2]).toContain('ON CONFLICT (budget_key) DO UPDATE');
    expect(statements[2]).toContain("<= now() - ($5::integer * interval '1 millisecond')");
    expect(statements[2]).toContain('budget.lease_token IS NULL');
    expect(() =>
      createPostgresRequestBudgetCore(createFakePool().pool, { limit: 1, windowMs: 0 }),
    ).toThrow();
  });
});
