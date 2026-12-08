import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * People sign in with their Employee ID and password (email stays for password resets and
 * notifications). Existing accounts get EMP0001-style IDs that administrators can change.
 * login_history keeps whatever was typed at sign-in, so its column is renamed.
 */
export const tables = [] as const;

const upStatements: string[] = [
  `ALTER TABLE users ADD COLUMN employee_id VARCHAR(32) NULL AFTER uuid`,
  `UPDATE users SET employee_id = CONCAT('EMP', LPAD(id, 4, '0')) WHERE employee_id IS NULL`,
  `ALTER TABLE users MODIFY employee_id VARCHAR(32) NOT NULL, ADD UNIQUE KEY uq_users_employee_id (employee_id)`,
  `ALTER TABLE login_history RENAME COLUMN email_attempted TO identifier_attempted`,
];

const downStatements: string[] = [
  `ALTER TABLE login_history RENAME COLUMN identifier_attempted TO email_attempted`,
  `ALTER TABLE users DROP INDEX uq_users_employee_id, DROP COLUMN employee_id`,
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
