import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Knex } from 'knex';

const here = path.dirname(fileURLToPath(import.meta.url));
// Running from src/ under tsx -> .ts migrations; from dist/ under node -> compiled .js.
const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';

export const migrationConfig: Knex.MigratorConfig = {
  directory: path.join(here, 'migrations'),
  loadExtensions: [extension],
  tableName: 'knex_migrations',
  // MySQL DDL auto-commits, so wrapping it in a transaction gives a false sense of safety.
  disableTransactions: true,
};

export const seedConfig: Knex.SeederConfig = {
  directory: path.join(here, 'seeds'),
  loadExtensions: [extension],
};

/** Runs an ordered list of SQL statements (one statement per string). */
export async function runStatements(knex: Knex, statements: readonly string[]): Promise<void> {
  for (const sql of statements) await knex.raw(sql);
}
