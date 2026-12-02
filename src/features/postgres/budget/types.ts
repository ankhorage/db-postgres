/*** Configure a durable, atomic PostgreSQL request budget. */
export interface PostgresRequestBudgetConfig {
  readonly connectionString: string;
  /** Maximum number of admitted requests per budget key; at least one. */
  readonly limit: number;
  /** Abort window applied to every admitted execution; defaults to ten seconds. */
  readonly timeoutMs?: number;
  /** Budget table name; defaults to `ankhorage_request_budget`. */
  readonly tableName?: string;
}

/*** Identify the budget a request draws from; structurally compatible with the API admission port. */
export interface PostgresRequestBudgetInput {
  readonly scope: {
    readonly appId: string;
    readonly projectId: string;
    readonly environment: string;
  };
  readonly operation: { readonly apiId: string };
}

/*** One admitted execution; releasing it stops its abort timer and never refunds the attempt. */
export interface PostgresRequestReservation {
  readonly signal: AbortSignal;
  releaseAsync(): Promise<void>;
}

/*** Durable admission shared across callers, processes and runtime isolates. */
export interface PostgresRequestBudget {
  /** Create the budget table when it does not exist; schema changes are always explicit. */
  ensureSchemaAsync(): Promise<void>;
  /** Atomically admit one request, or return `undefined` once the budget is exhausted. */
  reserveAsync(input: PostgresRequestBudgetInput): Promise<PostgresRequestReservation | undefined>;
  close(): Promise<void>;
}
