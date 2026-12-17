import type { DbCollectionDefinition } from '@ankhorage/contracts/db';
import { expect, test } from 'bun:test';

import type { PostgresPoolPort } from '../src/features/postgres/adapters/ports.js';
import { PostgresDbAdapter } from '../src/features/postgres/adapters/PostgresDbAdapter.js';

interface FakeColumn {
  readonly name: string;
  readonly type: string;
  readonly not_null: boolean;
  readonly default_expression: string | null;
  readonly is_generated?: boolean;
}
interface FakeTable {
  readonly columns: readonly FakeColumn[];
  readonly constraints: readonly {
    readonly kind: 'p' | 'u';
    readonly columns: readonly string[];
  }[];
}

const definition: DbCollectionDefinition = {
  name: 'people',
  primaryKey: 'id',
  fields: [
    { name: 'id', type: 'uuid', required: true },
    { name: 'email', type: 'text', required: true, unique: true },
    { name: 'age', type: 'number', defaultValue: 0 },
    { name: 'role', type: 'text', defaultValue: "it's" },
  ],
};

const matchingTable: FakeTable = {
  columns: [
    { name: 'id', type: 'uuid', not_null: true, default_expression: null },
    { name: 'email', type: 'text', not_null: true, default_expression: null },
    { name: 'age', type: 'double precision', not_null: false, default_expression: '0' },
    { name: 'role', type: 'text', not_null: false, default_expression: "'it''s'::text" },
  ],
  constraints: [
    { kind: 'p', columns: ['id'] },
    { kind: 'u', columns: ['email'] },
  ],
};

/** Fake database whose catalog answers come from `table`, and whose CREATE TABLE can be scripted. */
const createDatabase = (options: {
  readonly initial: FakeTable | null;
  readonly afterCreate?: FakeTable | null;
  readonly createError?: Error;
  readonly introspectionError?: Error;
}) => {
  const statements: string[] = [];
  const state = { table: options.initial };
  const pool: PostgresPoolPort = {
    query: <TRecord extends object>(text: string) => {
      statements.push(text);
      if (text.startsWith('CREATE TABLE')) {
        state.table = options.afterCreate === undefined ? state.table : options.afterCreate;
        if (options.createError) return Promise.reject(options.createError);
        return Promise.resolve({ rows: [] as TRecord[] });
      }
      if (options.introspectionError) return Promise.reject(options.introspectionError);
      const rows = text.includes('pg_constraint')
        ? (state.table?.constraints.map((c) => ({ kind: c.kind, columns: c.columns })) ?? [])
        : (state.table?.columns ?? []);
      return Promise.resolve({ rows: rows as unknown as TRecord[] });
    },
    connect: () => Promise.reject(new Error('unused')),
    end: () => Promise.resolve(),
  };
  return { adapter: new PostgresDbAdapter(pool), statements };
};

const createCount = (statements: readonly string[]) =>
  statements.filter((text) => text.startsWith('CREATE TABLE')).length;

test('reports created only after introspection verifies the new table', async () => {
  const { adapter, statements } = createDatabase({ initial: null, afterCreate: matchingTable });
  const result = await adapter.createCollection(definition);
  expect(result).toMatchObject({ ok: true, executed: true, provisioning: { status: 'created' } });
  expect(createCount(statements)).toBe(1);
});

test('reports compatible as executed without running DDL for a satisfying existing table', async () => {
  const { adapter, statements } = createDatabase({ initial: matchingTable });
  const result = await adapter.createCollection(definition);
  expect(result).toMatchObject({
    ok: true,
    executed: true,
    provisioning: { status: 'compatible' },
  });
  expect(createCount(statements)).toBe(0);
});

test('tolerates extra columns and a primary key implied NOT NULL', async () => {
  const { adapter } = createDatabase({
    initial: {
      ...matchingTable,
      columns: [
        ...matchingTable.columns,
        { name: 'note', type: 'text', not_null: false, default_expression: null },
      ],
    },
  });
  const result = await adapter.createCollection({
    ...definition,
    fields: [
      { name: 'id', type: 'uuid' },
      { name: 'email', type: 'text', required: true, unique: true },
    ],
  });
  expect(result).toMatchObject({ ok: true, provisioning: { status: 'compatible' } });
});

const extraColumnDefinition: DbCollectionDefinition = {
  ...definition,
  fields: [{ name: 'id', type: 'uuid', required: true }],
};

const extraColumn = (
  name: string,
  notNull: boolean,
  rest: Partial<FakeColumn> = {},
): FakeTable => ({
  columns: [
    { name: 'id', type: 'uuid', not_null: true, default_expression: null },
    { name, type: 'text', not_null: notNull, default_expression: null, ...rest },
  ],
  constraints: [{ kind: 'p', columns: ['id'] }],
});

test('reports incompatible for an undeclared NOT NULL column without default or generation', async () => {
  const { adapter, statements } = createDatabase({ initial: extraColumn('tenant', true) });
  const result = await adapter.createCollection(extraColumnDefinition);
  expect(result).toMatchObject({
    ok: false,
    error: { code: 'COLLECTION_INCOMPATIBLE' },
    provisioning: { status: 'incompatible', conflicts: [{ field: 'tenant' }] },
  });
  expect(createCount(statements)).toBe(0);
});

test('tolerates undeclared columns that are nullable, defaulted, or database-generated', async () => {
  const tables = [
    extraColumn('optional', false),
    extraColumn('serial', true, { default_expression: "nextval('s'::regclass)" }),
    extraColumn('identity', true, { is_generated: true }),
  ];
  for (const initial of tables) {
    const { adapter } = createDatabase({ initial });
    const result = await adapter.createCollection(extraColumnDefinition);
    expect(result).toMatchObject({ ok: true, provisioning: { status: 'compatible' } });
  }
});

test('reports failed, not created, when a created table has an unsatisfiable extra column', async () => {
  const { adapter } = createDatabase({ initial: null, afterCreate: extraColumn('tenant', true) });
  const result = await adapter.createCollection(extraColumnDefinition);
  expect(result).toMatchObject({ ok: false, provisioning: { status: 'failed' } });
});

test('compares canonicalized datetime, json, and uuid defaults by meaning', async () => {
  const { adapter } = createDatabase({
    initial: {
      columns: [
        {
          name: 'at',
          type: 'timestamp with time zone',
          not_null: false,
          default_expression: "'2020-01-01 00:00:00+00'::timestamp with time zone",
        },
        { name: 'doc', type: 'jsonb', not_null: false, default_expression: '\'{"a": 1}\'::jsonb' },
        {
          name: 'ref',
          type: 'uuid',
          not_null: false,
          default_expression: "'0000000A-0000-0000-0000-000000000000'::uuid",
        },
      ],
      constraints: [],
    },
  });
  const result = await adapter.createCollection({
    name: 'events',
    fields: [
      { name: 'at', type: 'datetime', defaultValue: '2020-01-01T00:00:00Z' },
      { name: 'doc', type: 'json', defaultValue: '{"a":1}' },
      { name: 'ref', type: 'uuid', defaultValue: '0000000a-0000-0000-0000-000000000000' },
    ],
  });
  expect(result).toMatchObject({ ok: true, provisioning: { status: 'compatible' } });
});

test('reports incompatible with conflicts and never alters an existing table', async () => {
  const { adapter, statements } = createDatabase({
    initial: {
      columns: [
        { name: 'id', type: 'text', not_null: true, default_expression: null },
        { name: 'email', type: 'text', not_null: false, default_expression: null },
        { name: 'age', type: 'double precision', not_null: false, default_expression: '5' },
      ],
      constraints: [],
    },
  });
  const result = await adapter.createCollection(definition);
  expect(result).toMatchObject({
    ok: false,
    error: { code: 'COLLECTION_INCOMPATIBLE' },
    provisioning: { status: 'incompatible' },
  });
  const provisioning = result.ok ? undefined : result.provisioning;
  const conflicts = provisioning?.status === 'incompatible' ? provisioning.conflicts : [];
  const fields = conflicts.map((conflict) => conflict.field);
  expect(fields).toEqual(['id', 'email', 'email', 'age', 'role', 'id']);
  expect(statements.every((text) => !/^(CREATE|ALTER|DROP)/u.test(text))).toBe(true);
});

test('reports failed when creation fails and the table still does not exist', async () => {
  const error = Object.assign(new Error('permission denied'), { code: '42501' });
  const { adapter } = createDatabase({ initial: null, createError: error });
  expect(await adapter.createCollection(definition)).toMatchObject({
    ok: false,
    error: { code: '42501' },
    provisioning: { status: 'failed' },
  });
});

test('reports failed when the catalog cannot be read', async () => {
  const { adapter, statements } = createDatabase({
    initial: null,
    introspectionError: new Error('connection lost'),
  });
  expect(await adapter.createCollection(definition)).toMatchObject({
    ok: false,
    provisioning: { status: 'failed' },
  });
  expect(createCount(statements)).toBe(0);
});

test('reports failed when the created table cannot be verified', async () => {
  const missing = createDatabase({ initial: null, afterCreate: null });
  expect(await missing.adapter.createCollection(definition)).toMatchObject({
    ok: false,
    error: { code: 'COLLECTION_VERIFICATION_FAILED' },
    provisioning: { status: 'failed' },
  });
  const mismatched = createDatabase({
    initial: null,
    afterCreate: { ...matchingTable, constraints: [] },
  });
  expect(await mismatched.adapter.createCollection(definition)).toMatchObject({
    ok: false,
    error: { code: 'COLLECTION_VERIFICATION_FAILED' },
    provisioning: { status: 'failed' },
  });
});

test('resolves a concurrent creation race by the actual table state', async () => {
  const duplicate = Object.assign(new Error('relation exists'), { code: '42P07' });
  const compatible = createDatabase({
    initial: null,
    afterCreate: matchingTable,
    createError: duplicate,
  });
  expect(await compatible.adapter.createCollection(definition)).toMatchObject({
    ok: true,
    executed: true,
    provisioning: { status: 'compatible' },
  });
});

test('does not claim provisioning for generated SQL or invalid definitions', async () => {
  const { adapter, statements } = createDatabase({ initial: null });
  const generated = adapter.generateCreateCollectionSql(definition);
  expect(generated).toMatchObject({ ok: true, executed: false });
  expect('provisioning' in generated).toBe(false);
  const invalid = await adapter.createCollection({ name: 'bad name', fields: [] });
  expect(invalid.ok).toBe(false);
  expect('provisioning' in invalid).toBe(false);
  expect(statements).toEqual([]);
});

test('scopes introspection to the requested schema', async () => {
  const calls: unknown[] = [];
  const pool: PostgresPoolPort = {
    query: <TRecord extends object>(_text: string, values?: readonly unknown[]) => {
      calls.push(values);
      return Promise.resolve({ rows: [] as TRecord[] });
    },
    connect: () => Promise.reject(new Error('unused')),
    end: () => Promise.resolve(),
  };
  await new PostgresDbAdapter(pool).createCollection({ ...definition, schema: 'app' });
  expect(calls[0]).toEqual(['people', 'app']);
});
