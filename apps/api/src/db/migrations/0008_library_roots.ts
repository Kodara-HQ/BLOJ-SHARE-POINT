import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * Phase 4: one root folder per library. `root_key` is set only for parentless folders
 * ('company', 'department:<id>', 'personal:<ownerId>') so the unique key makes concurrent
 * lazy root creation safe.
 */
export const tables = [] as const;

const upStatements: string[] = [
  `ALTER TABLE folders
     ADD COLUMN root_key VARCHAR(40) AS (
       CASE
         WHEN parent_id IS NOT NULL THEN NULL
         WHEN library_type = 'company' THEN 'company'
         WHEN library_type = 'department' THEN CONCAT('department:', department_id)
         ELSE CONCAT('personal:', owner_id)
       END) STORED,
     ADD UNIQUE KEY uq_folders_root_key (root_key)`,
];

const downStatements: string[] = ['ALTER TABLE folders DROP INDEX uq_folders_root_key, DROP COLUMN root_key'];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
