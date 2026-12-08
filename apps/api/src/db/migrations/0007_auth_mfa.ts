import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/** Phase 2: pending MFA enrolment secret and TOTP replay protection. */
export const tables = [] as const;

const upStatements: string[] = [
  `ALTER TABLE users
     ADD COLUMN mfa_pending_secret_enc VARBINARY(255) NULL AFTER mfa_secret_enc,
     ADD COLUMN mfa_last_used_step BIGINT UNSIGNED NULL AFTER mfa_pending_secret_enc`,
];

const downStatements: string[] = [
  'ALTER TABLE users DROP COLUMN mfa_last_used_step, DROP COLUMN mfa_pending_secret_enc',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
