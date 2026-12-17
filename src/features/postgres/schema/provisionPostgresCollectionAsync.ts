import type {
  DbAdapterError,
  DbAdminResult,
  DbCollectionConflict,
  DbCollectionDefinition,
} from '@ankhorage/contracts/db';

import type { PostgresCollectionSnapshot } from '../../../types/postgresSchema.js';
import type { PostgresQueryPort } from '../adapters/ports.js';
import { toPostgresAdapterError } from '../utils/toPostgresAdapterError.js';
import { comparePostgresCollection } from './comparePostgresCollection.js';
import { introspectPostgresCollectionAsync } from './introspectPostgresCollectionAsync.js';

type Inspection =
  | { readonly ok: true; readonly snapshot: PostgresCollectionSnapshot | null }
  | { readonly ok: false; readonly error: DbAdapterError };

/**
 * Provisions a collection and reports a verified outcome from real catalog introspection.
 *
 * A missing table is created with the supplied non-destructive `CREATE TABLE` and then read back;
 * `created` is reported only when the introspected result satisfies the definition. An existing
 * table is never altered: it is reported as `compatible` (confirmed by live introspection, so the
 * result is `executed: true` even though no DDL ran) or `incompatible`. Any failure to inspect,
 * create, or verify is `failed`, so provisioning is never confirmed without verification.
 */
export const provisionPostgresCollectionAsync = async (
  db: PostgresQueryPort,
  input: DbCollectionDefinition,
  sql: string,
): Promise<DbAdminResult> => {
  const before = await inspect(db, input);
  if (!before.ok) return failed(before.error);
  if (before.snapshot) return toExistingOutcome(input, sql, before.snapshot);

  const creation = await create(db, sql);
  // A concurrent creator or partial failure is resolved by the actual table state, not the error.
  const after = await inspect(db, input);
  if (!after.ok) return failed(creation.error ?? after.error);
  if (!after.snapshot) return failed(creation.error ?? verificationError('Table was not found.'));
  if (!creation.error) return toCreatedOutcome(input, sql, after.snapshot);
  return toExistingOutcome(input, sql, after.snapshot);
};

const inspect = async (
  db: PostgresQueryPort,
  input: DbCollectionDefinition,
): Promise<Inspection> => {
  try {
    return { ok: true, snapshot: await introspectPostgresCollectionAsync(db, input) };
  } catch (cause) {
    return { ok: false, error: toPostgresAdapterError(cause) };
  }
};

const create = async (
  db: PostgresQueryPort,
  sql: string,
): Promise<{ readonly error?: DbAdapterError }> => {
  try {
    await db.query(sql);
    return {};
  } catch (cause) {
    return { error: toPostgresAdapterError(cause) };
  }
};

const toExistingOutcome = (
  input: DbCollectionDefinition,
  sql: string,
  snapshot: PostgresCollectionSnapshot,
): DbAdminResult => {
  const conflicts = comparePostgresCollection(input, snapshot);
  return conflicts.length === 0
    ? { ok: true, executed: true, sql, provisioning: { status: 'compatible' } }
    : {
        ok: false,
        error: {
          code: 'COLLECTION_INCOMPATIBLE',
          message: `Collection "${input.name}" already exists and does not satisfy the definition: ${describe(conflicts)}`,
        },
        provisioning: { status: 'incompatible', conflicts },
      };
};

const toCreatedOutcome = (
  input: DbCollectionDefinition,
  sql: string,
  snapshot: PostgresCollectionSnapshot,
): DbAdminResult => {
  const conflicts = comparePostgresCollection(input, snapshot);
  return conflicts.length === 0
    ? { ok: true, executed: true, sql, provisioning: { status: 'created' } }
    : failed(verificationError(describe(conflicts)));
};

const failed = (error: DbAdapterError): DbAdminResult => ({
  ok: false,
  error,
  provisioning: { status: 'failed' },
});

const verificationError = (detail: string): DbAdapterError => ({
  code: 'COLLECTION_VERIFICATION_FAILED',
  message: `Created collection could not be verified: ${detail}`,
});

const describe = (conflicts: readonly DbCollectionConflict[]): string =>
  conflicts.map((conflict) => conflict.message).join(' ');
