import type { Knex } from 'knex';

/** Runs an ordered list of SQL statements (one statement per string). */
export async function runStatements(knex: Knex, statements: readonly string[]): Promise<void> {
  for (const sql of statements) await knex.raw(sql);
}
