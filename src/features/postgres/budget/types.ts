/*** Configure a durable, atomic PostgreSQL request budget. */
export interface PostgresRequestBudgetConfig {
  readonly connectionString: string;
  /** Maximum number of admitted requests per budget key, in total or per `windowMs`; at least one. */
  readonly limit: number;
  /**
   * Length of the fixed window that `limit` applies to, in milliseconds. Omit it to keep a
   * lifetime budget. A window opens with its first admission on the database clock.
   */
  readonly windowMs?: number;
  /** Abort window applied to every admitted execution; defaults to fifteen seconds. */
  readonly timeoutMs?: number;
  /** Minimum spacing per budget key between admissions and from the previous settled execution; defaults to one second. */
  readonly minIntervalMs?: number;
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

/*** One admitted execution; it holds the key's single-flight lease until released and never refunds the attempt. */
export interface PostgresRequestReservation {
  readonly signal: AbortSignal;
  releaseAsync(): Promise<void>;
}

/*** Durable admission shared across callers, processes and runtime isolates. */
export interface PostgresRequestBudget {
  /**
   * Create the budget table when it does not exist, and add the window column when `windowMs` is
   * configured; existing rows are kept. Schema changes are always explicit.
   */
  ensureSchemaAsync(): Promise<void>;
  /**
   * Atomically admit one request, or return `undefined` when the budget or its current window is exhausted, another
   * execution holds the lease, or the minimum spacing has not elapsed. Rejects when the state
   * cannot be established, so callers never execute on uncertain admission. A lease never
   * expires on its own: if a holder crashes or its release cannot be confirmed, the key stays
   * closed until an operator clears `lease_token` for that `budget_key`.
   */
  reserveAsync(input: PostgresRequestBudgetInput): Promise<PostgresRequestReservation | undefined>;
  close(): Promise<void>;
}
