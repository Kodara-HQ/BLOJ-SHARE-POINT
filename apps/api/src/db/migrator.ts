import type { Knex } from 'knex';
import { migrationSource } from './migrations/index.js';

export const migrationConfig: Knex.MigratorConfig = {
  migrationSource,
  tableName: 'knex_migrations',
  // MySQL DDL auto-commits, so wrapping it in a transaction gives a false sense of safety.
  disableTransactions: true,
};
