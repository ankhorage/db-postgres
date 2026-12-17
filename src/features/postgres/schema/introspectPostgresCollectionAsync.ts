import type { DbCollectionReference } from '@ankhorage/contracts/db';

import type {
  PostgresCollectionSnapshot,
  PostgresConstraintSnapshot,
} from '../../../types/postgresSchema.js';
import type { PostgresQueryPort } from '../adapters/ports.js';

interface ColumnRow {
  readonly name: string;
  readonly type: string;
  readonly not_null: boolean;
  readonly default_expression: string | null;
  readonly is_generated: boolean;
}

interface ConstraintRow {
  readonly kind: string;
  readonly columns: readonly string[];
}

// Ordinary and partitioned tables only: views and sequences must not count as existing collections.
const COLUMNS_SQL = `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_expression, (a.attidentity::text <> '' OR a.attgenerated::text <> '') AS is_generated
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE c.relname = $1 AND n.nspname = COALESCE($2::text, current_schema()) AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

const CONSTRAINTS_SQL = `SELECT con.contype::text AS kind, array_agg(att.attname::text ORDER BY k.ord) AS columns
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
WHERE c.relname = $1 AND n.nspname = COALESCE($2::text, current_schema()) AND c.relkind IN ('r', 'p') AND con.contype IN ('p', 'u')
GROUP BY con.oid, con.contype`;

/**
 * Reads the actual column and key shape of a table from the PostgreSQL catalog.
 *
 * Resolves to `null` when no ordinary table with that name exists. Query failures reject so the
 * caller can report them as failed provisioning instead of guessing the table state.
 */
export const introspectPostgresCollectionAsync = async (
  db: PostgresQueryPort,
  input: DbCollectionReference,
): Promise<PostgresCollectionSnapshot | null> => {
  const values = [input.name, input.schema ?? null];
  const columns = await db.query<ColumnRow>(COLUMNS_SQL, values);
  if (columns.rows.length === 0) return null;
  const constraints = await db.query<ConstraintRow>(CONSTRAINTS_SQL, values);
  return {
    columns: columns.rows.map((row) => ({
      name: row.name,
      type: row.type,
      notNull: row.not_null,
      defaultExpression: row.default_expression,
      generated: row.is_generated,
    })),
    constraints: constraints.rows.map(toConstraint),
  };
};

const toConstraint = (row: ConstraintRow): PostgresConstraintSnapshot => ({
  kind: row.kind === 'p' ? 'primaryKey' : 'unique',
  columns: row.columns,
});
