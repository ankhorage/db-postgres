import { describe, expect, it } from 'bun:test';

import { createNeonPostgresRequestBudget } from './createNeonPostgresRequestBudget.js';
import { createPostgresRequestBudget } from './createPostgresRequestBudget.js';

describe('request budget factories', () => {
  it('fail fast on an empty connection string without opening a connection', () => {
    expect(() => createPostgresRequestBudget({ connectionString: ' ', limit: 1 })).toThrow();
    expect(() => createNeonPostgresRequestBudget({ connectionString: '', limit: 1 })).toThrow();
  });
});
