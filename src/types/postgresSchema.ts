/** A column as reported by PostgreSQL's catalog. */
export interface PostgresColumnSnapshot {
  readonly name: string;
  /** Canonical type name from `format_type`, for example `double precision`. */
  readonly type: string;
  readonly notNull: boolean;
  /** Default expression from `pg_get_expr`, or `null` when the column has no default. */
  readonly defaultExpression: string | null;
  /** Whether the database generates the value, via an identity or a generated column. */
  readonly generated: boolean;
}

/** A primary-key or unique constraint with its ordered column names. */
export interface PostgresConstraintSnapshot {
  readonly kind: 'primaryKey' | 'unique';
  readonly columns: readonly string[];
}

/** The introspected shape of an existing PostgreSQL table. */
export interface PostgresCollectionSnapshot {
  readonly columns: readonly PostgresColumnSnapshot[];
  readonly constraints: readonly PostgresConstraintSnapshot[];
}
