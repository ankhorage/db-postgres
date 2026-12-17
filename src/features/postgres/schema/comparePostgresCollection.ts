import type {
  DbCollectionConflict,
  DbCollectionDefinition,
  DbFieldDefinition,
} from '@ankhorage/contracts/db';

import type {
  PostgresCollectionSnapshot,
  PostgresColumnSnapshot,
} from '../../../types/postgresSchema.js';

const POSTGRES_TYPE_BY_FIELD_TYPE: Record<DbFieldDefinition['type'], string> = {
  text: 'text',
  number: 'double precision',
  boolean: 'boolean',
  datetime: 'timestamp with time zone',
  json: 'jsonb',
  uuid: 'uuid',
};

/**
 * Lists every reason an introspected table cannot satisfy a collection definition.
 *
 * An empty result means the table is compatible. Extra nullable columns, extra columns with a
 * default or database-generated value, and extra constraints are tolerated. A missing column, a
 * different type, a missing required, unique, or primary-key guarantee, a different default, or an
 * undeclared NOT NULL column without a default or generated value is a conflict, because it makes
 * declarative inserts fail. Comparison is purely read-only.
 */
export const comparePostgresCollection = (
  definition: DbCollectionDefinition,
  snapshot: PostgresCollectionSnapshot,
): readonly DbCollectionConflict[] => [
  ...definition.fields.flatMap((field) => compareField(field, snapshot)),
  ...comparePrimaryKey(definition, snapshot),
  ...compareExtraColumns(definition, snapshot),
];

/** Flags undeclared columns that inserts cannot satisfy: NOT NULL without default or generation. */
const compareExtraColumns = (
  definition: DbCollectionDefinition,
  snapshot: PostgresCollectionSnapshot,
): readonly DbCollectionConflict[] => {
  const declared = new Set(definition.fields.map((field) => field.name));
  return snapshot.columns
    .filter(
      (column) =>
        !declared.has(column.name) &&
        column.notNull &&
        column.defaultExpression === null &&
        !column.generated,
    )
    .map((column) => ({
      field: column.name,
      message: `Column "${column.name}" is not declared, is NOT NULL, and has no default or generated value.`,
    }));
};

const compareField = (
  field: DbFieldDefinition,
  snapshot: PostgresCollectionSnapshot,
): readonly DbCollectionConflict[] => {
  const column = snapshot.columns.find((candidate) => candidate.name === field.name);
  if (!column) return [{ field: field.name, message: `Column "${field.name}" is missing.` }];
  const expectedType = POSTGRES_TYPE_BY_FIELD_TYPE[field.type];
  if (column.type !== expectedType)
    return [
      {
        field: field.name,
        message: `Column "${field.name}" has type ${column.type}, expected ${expectedType}.`,
      },
    ];
  const isPrimaryKey = snapshot.constraints.some(
    (constraint) =>
      constraint.kind === 'primaryKey' &&
      constraint.columns.length === 1 &&
      constraint.columns[0] === field.name,
  );
  return [
    ...compareNullability(field, column, isPrimaryKey),
    ...compareUniqueness(field, snapshot, isPrimaryKey),
    ...compareDefault(field, column),
  ];
};

const compareNullability = (
  field: DbFieldDefinition,
  column: PostgresColumnSnapshot,
  isPrimaryKey: boolean,
): readonly DbCollectionConflict[] => {
  const required = field.required === true;
  // Primary-key columns are implicitly NOT NULL regardless of the field flag.
  if (required && !column.notNull)
    return [{ field: field.name, message: `Column "${field.name}" must be NOT NULL.` }];
  if (!required && column.notNull && !isPrimaryKey)
    return [{ field: field.name, message: `Column "${field.name}" must be nullable.` }];
  return [];
};

const compareUniqueness = (
  field: DbFieldDefinition,
  snapshot: PostgresCollectionSnapshot,
  isPrimaryKey: boolean,
): readonly DbCollectionConflict[] => {
  if (field.unique !== true || isPrimaryKey) return [];
  const unique = snapshot.constraints.some(
    (constraint) => constraint.columns.length === 1 && constraint.columns[0] === field.name,
  );
  return unique
    ? []
    : [{ field: field.name, message: `Column "${field.name}" must have a UNIQUE constraint.` }];
};

const compareDefault = (
  field: DbFieldDefinition,
  column: PostgresColumnSnapshot,
): readonly DbCollectionConflict[] => {
  if (field.defaultValue === undefined) return [];
  return defaultMatches(field, field.defaultValue, column.defaultExpression)
    ? []
    : [
        {
          field: field.name,
          message: `Column "${field.name}" has default ${column.defaultExpression ?? 'none'}, expected ${String(field.defaultValue)}.`,
        },
      ];
};

const comparePrimaryKey = (
  definition: DbCollectionDefinition,
  snapshot: PostgresCollectionSnapshot,
): readonly DbCollectionConflict[] => {
  if (definition.primaryKey === undefined) return [];
  const matches = snapshot.constraints.some(
    (constraint) =>
      constraint.kind === 'primaryKey' &&
      constraint.columns.length === 1 &&
      constraint.columns[0] === definition.primaryKey,
  );
  return matches
    ? []
    : [
        {
          field: definition.primaryKey,
          message: `Primary key must be exactly "${definition.primaryKey}".`,
        },
      ];
};

const defaultMatches = (
  field: DbFieldDefinition,
  expected: NonNullable<DbFieldDefinition['defaultValue']> | null,
  expression: string | null,
): boolean => {
  const actual = expression === null ? null : normalizeDefaultExpression(expression);
  if (expected === null) return actual === null || actual.toUpperCase() === 'NULL';
  if (actual === null) return false;
  if (typeof expected === 'number') return actual.trim() !== '' && Number(actual) === expected;
  if (typeof expected === 'boolean') return actual.toLowerCase() === String(expected);
  return stringDefaultMatches(field.type, expected, actual);
};

// PostgreSQL canonicalizes some literals when storing a default, so compare by meaning.
const stringDefaultMatches = (
  type: DbFieldDefinition['type'],
  expected: string,
  actual: string,
): boolean => {
  if (type === 'datetime') return sameInstant(expected, actual);
  if (type === 'json') return sameJson(expected, actual);
  if (type === 'uuid') return expected.toLowerCase() === actual.toLowerCase();
  return actual === expected;
};

const sameInstant = (expected: string, actual: string): boolean => {
  const toTime = (value: string): number =>
    Date.parse(
      value
        .trim()
        .replace(' ', 'T')
        .replace(/([+-]\d{2})$/u, '$1:00'),
    );
  const expectedTime = toTime(expected);
  return !Number.isNaN(expectedTime) && expectedTime === toTime(actual);
};

const sameJson = (expected: string, actual: string): boolean => {
  try {
    return (
      JSON.stringify(JSON.parse(expected) as unknown) ===
      JSON.stringify(JSON.parse(actual) as unknown)
    );
  } catch {
    return false;
  }
};

/** Drops trailing casts, wrapping parentheses, and string-literal quoting from a default. */
const normalizeDefaultExpression = (expression: string): string => {
  const uncast = expression.replace(/(?:::[A-Za-z_][A-Za-z0-9_ ]*(?:\[\])?)+$/u, '').trim();
  const unwrapped = /^\((.*)\)$/u.exec(uncast)?.[1] ?? uncast;
  const quoted = /^'(.*)'$/su.exec(unwrapped);
  return quoted?.[1] === undefined ? unwrapped : quoted[1].replaceAll("''", "'");
};
