import type { Knex } from 'knex';
import * as m0001 from './0001_organisation_rbac.js';
import * as m0002 from './0002_auth.js';
import * as m0003 from './0003_library.js';
import * as m0004 from './0004_access_collaboration.js';
import * as m0005 from './0005_approvals.js';
import * as m0006 from './0006_operations.js';
import * as m0007 from './0007_auth_mfa.js';
import * as m0008 from './0008_library_roots.js';
import * as m0009 from './0009_notifications.js';
import * as m0010 from './0010_admin_ops.js';
import * as m0011 from './0011_employee_id.js';
import * as m0012 from './0012_department_scoped_admin.js';
import * as m0013 from './0013_deletable_users.js';

interface Migration {
  up(knex: Knex): Promise<void>;
  down(knex: Knex): Promise<void>;
}

/**
 * Ordered migration registry. Migrations are imported statically instead of being discovered on
 * disk, so names are identical in development (.ts) and production (.js) and module resolution
 * is handled by the same loader as the rest of the app. Append new migrations; never reorder.
 */
export const MIGRATIONS: ReadonlyArray<readonly [name: string, migration: Migration]> = [
  ['0001_organisation_rbac', m0001],
  ['0002_auth', m0002],
  ['0003_library', m0003],
  ['0004_access_collaboration', m0004],
  ['0005_approvals', m0005],
  ['0006_operations', m0006],
  ['0007_auth_mfa', m0007],
  ['0008_library_roots', m0008],
  ['0009_notifications', m0009],
  ['0010_admin_ops', m0010],
  ['0011_employee_id', m0011],
  ['0012_department_scoped_admin', m0012],
  ['0013_deletable_users', m0013],
];

export const migrationSource: Knex.MigrationSource<string> = {
  getMigrations: async () => MIGRATIONS.map(([name]) => name),
  getMigrationName: (name) => name,
  getMigration: async (name) => {
    const entry = MIGRATIONS.find(([n]) => n === name);
    if (!entry) throw new Error(`Unknown migration ${name}`);
    return entry[1];
  },
};
