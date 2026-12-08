import type { Knex } from 'knex';

/** Tables the runtime user may only read and append to (docs/02 §5 rule 6). */
export const APPEND_ONLY_TABLES: readonly string[] = ['activity_logs'];
/** Owned by the migration user; the API never touches them. */
const MIGRATION_TABLES = new Set(['knex_migrations', 'knex_migrations_lock']);

const ACCOUNT = /^[A-Za-z0-9_]{1,32}$/;
const HOST = /^[A-Za-z0-9_.%:-]{1,255}$/;

export interface TableGrant {
  table: string;
  appendOnly: boolean;
}

/** One grant per table: a database-wide grant can't be narrowed per table in MySQL. */
export async function appGrants(db: Knex, database: string): Promise<TableGrant[]> {
  const tables = await db('information_schema.tables')
    .where({ table_schema: database, table_type: 'BASE TABLE' })
    .orderBy('table_name')
    .select<{ name: string }[]>({ name: 'table_name' });
  return tables
    .map((t) => t.name)
    .filter((t) => !MIGRATION_TABLES.has(t))
    .map((table) => ({ table, appendOnly: APPEND_ONLY_TABLES.includes(table) }));
}

/**
 * Applies the runtime account's grants; run after every migration. Update/delete rights on
 * append-only tables are revoked first, so re-running also repairs a too-generous grant.
 */
export async function applyAppGrants(
  db: Knex,
  database: string,
  user: string,
  host: string,
): Promise<number> {
  if (!ACCOUNT.test(user) || !HOST.test(host)) throw new Error('Invalid account name or host');
  const grants = await appGrants(db, database);
  for (const g of grants) {
    if (g.appendOnly) {
      // Fails harmlessly when there is nothing to revoke.
      await db
        .raw('REVOKE UPDATE, DELETE ON ??.?? FROM ?@?', [database, g.table, user, host])
        .catch(() => undefined);
      await db.raw('GRANT SELECT, INSERT ON ??.?? TO ?@?', [database, g.table, user, host]);
    } else {
      await db.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON ??.?? TO ?@?', [database, g.table, user, host]);
    }
  }
  return grants.length;
}
