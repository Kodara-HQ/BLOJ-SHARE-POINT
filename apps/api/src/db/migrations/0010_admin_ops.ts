import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * Phase 9: retention and admin operations.
 * - documents.retention_flagged_at: set when a `flag_for_review` retention policy matched, so the
 *   owner is told once (cleared when a new version is saved).
 * - ix_login_history_created: the failed-login monitor lists newest first across all users.
 */
export const tables = [] as const;

const upStatements: string[] = [
  `ALTER TABLE documents ADD COLUMN retention_flagged_at DATETIME NULL`,
  `ALTER TABLE login_history ADD KEY ix_login_history_created (created_at)`,
];

const downStatements: string[] = [
  `ALTER TABLE login_history DROP INDEX ix_login_history_created`,
  `ALTER TABLE documents DROP COLUMN retention_flagged_at`,
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
