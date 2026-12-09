import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * Super Admins can delete user accounts (docs/03 §14). Records that must outlive the person
 * (approval runs and comments, shares and external links they created) keep their rows and
 * lose only the link to the account: the columns become nullable with ON DELETE SET NULL, and
 * the app shows "deleted user".
 */
export const tables = [] as const;

const relax = (table: string, column: string, fk: string) => [
  `ALTER TABLE ${table} DROP FOREIGN KEY ${fk}`,
  `ALTER TABLE ${table} MODIFY ${column} INT UNSIGNED NULL`,
  `ALTER TABLE ${table} ADD CONSTRAINT ${fk} FOREIGN KEY (${column}) REFERENCES users (id) ON DELETE SET NULL`,
];

const tighten = (table: string, column: string, fk: string) => [
  `ALTER TABLE ${table} DROP FOREIGN KEY ${fk}`,
  `ALTER TABLE ${table} MODIFY ${column} INT UNSIGNED NOT NULL`,
  `ALTER TABLE ${table} ADD CONSTRAINT ${fk} FOREIGN KEY (${column}) REFERENCES users (id)`,
];

const COLUMNS: [string, string, string][] = [
  ['approvals', 'submitted_by', 'fk_approvals_submitter'],
  ['approval_comments', 'user_id', 'fk_ac_user'],
  ['document_shares', 'shared_by', 'fk_shares_by'],
  ['external_share_links', 'created_by', 'fk_external_links_creator'],
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(
    knex,
    COLUMNS.flatMap(([t, c, fk]) => relax(t, c, fk)),
  );
}

/** Fails if rows of deleted users exist (their links are gone); that is intended. */
export async function down(knex: Knex): Promise<void> {
  await runStatements(
    knex,
    COLUMNS.flatMap(([t, c, fk]) => tighten(t, c, fk)),
  );
}
