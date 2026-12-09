import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * Document access is departmental: only Super Admin sees every department's documents.
 * Company Admin's document grants move from company to department scope (their own
 * department). Administration grants are unchanged, and grants a Super Admin has already
 * edited away from company scope are left alone.
 */
export const tables = [] as const;

const scopeChange = (from: string, to: string) =>
  `UPDATE role_permissions rp
     JOIN roles r ON r.id = rp.role_id
     JOIN permissions p ON p.id = rp.permission_id
      SET rp.scope = '${to}'
    WHERE r.code = 'company_admin' AND p.category = 'document' AND rp.scope = '${from}'`;

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, [scopeChange('company', 'department')]);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, [scopeChange('department', 'company')]);
}
