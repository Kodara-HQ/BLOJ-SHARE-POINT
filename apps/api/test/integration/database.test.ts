/**
 * Runs the real migrations + seed against MySQL 8. Requires TEST_DATABASE_URL whose database
 * name ends in "_test" (the database is wiped). Skipped otherwise; always runs in CI.
 */
import { DEFAULT_DEPARTMENTS, DEFAULT_ROLE_PERMISSIONS, PERMISSION_CODES, ROLES } from '@dmcs/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, parseMysqlUrl, type Knex } from '../../src/db/knex.js';
import { migrationConfig } from '../../src/db/migrator.js';
import { seedReferenceData } from '../../src/db/seeds/referenceData.js';

const url = process.env.TEST_DATABASE_URL;

const EXPECTED_TABLES = [
  'activity_logs',
  'approval_comments',
  'approval_steps',
  'approval_workflow_steps',
  'approval_workflows',
  'approvals',
  'backup_runs',
  'categories',
  'departments',
  'document_access',
  'document_collaborators',
  'document_permissions',
  'document_shares',
  'document_tags',
  'document_version_contributors',
  'document_versions',
  'documents',
  'external_share_links',
  'favourites',
  'folders',
  'login_history',
  'mfa_recovery_codes',
  'notifications',
  'onlyoffice_callbacks',
  'password_resets',
  'permissions',
  'retention_policies',
  'role_permissions',
  'roles',
  'sessions',
  'system_settings',
  'tags',
  'user_group_members',
  'user_groups',
  'user_roles',
  'users',
].sort();

async function appTables(db: Knex, database: string): Promise<string[]> {
  const rows = await db('information_schema.tables')
    .where({ table_schema: database, table_type: 'BASE TABLE' })
    .whereNot('table_name', 'like', 'knex_migrations%')
    .select<{ name: string }[]>({ name: 'table_name' });
  return rows.map((r) => r.name).sort();
}

describe.skipIf(!url)('database migrations & seed (MySQL 8)', () => {
  let db: Knex;
  let database: string;

  beforeAll(async () => {
    database = parseMysqlUrl(url!).database;
    if (!database.endsWith('_test')) throw new Error('TEST_DATABASE_URL database name must end in _test');
    db = createDb(url!, { poolMax: 2, sslCaPath: process.env.DB_SSL_CA });
    const [[version]] = (await db.raw('SELECT VERSION() AS v')) as [[{ v: string }]];
    if (!/^8\./.test(version.v) || /mariadb/i.test(version.v)) {
      throw new Error(`MySQL 8.x required, got ${version.v}`);
    }
    await db.migrate.rollback(migrationConfig, true);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('applies all migrations and creates every table', async () => {
    await db.migrate.latest(migrationConfig);
    expect(await appTables(db, database)).toEqual(EXPECTED_TABLES);
  });

  it('seeds reference data idempotently', async () => {
    await seedReferenceData(db);
    await seedReferenceData(db);
    const count = async (t: string) => Number((await db(t).count<{ c: number }[]>({ c: '*' }))[0]!.c);
    expect(await count('roles')).toBe(ROLES.length);
    expect(await count('permissions')).toBe(PERMISSION_CODES.length);
    const expectedGrants = Object.values(DEFAULT_ROLE_PERMISSIONS).reduce(
      (n, g) => n + Object.keys(g).length,
      0,
    );
    expect(await count('role_permissions')).toBe(expectedGrants);
    expect(await count('departments')).toBe(DEFAULT_DEPARTMENTS.length);
  });

  it('does not overwrite administrator changes to role grants on re-seed', async () => {
    const viewer = await db('roles').where({ code: 'viewer' }).first<{ id: number }>('id');
    const download = await db('permissions').where({ code: 'document.download' }).first<{ id: number }>('id');
    await db('role_permissions').insert({
      role_id: viewer.id,
      permission_id: download.id,
      scope: 'department',
    });
    await seedReferenceData(db);
    const grants = await db('role_permissions').where({ role_id: viewer.id });
    expect(grants).toHaveLength(2);
  });

  it('enforces CHECK and UNIQUE constraints', async () => {
    await expect(db('departments').insert({ code: 'bad code', name: 'Bad' })).rejects.toThrow(
      /ck_departments_code/,
    );

    const dept = await db('departments').where({ code: 'HR' }).first<{ id: number }>('id');
    const [userId] = await db('users').insert({
      uuid: '00000000-0000-4000-8000-000000000001',
      employee_id: 'HR-1',
      email: 'a@example.com',
      password_hash: 'x',
      first_name: 'A',
      last_name: 'B',
      department_id: dept.id,
    });
    await expect(
      db('users').insert({
        uuid: '00000000-0000-4000-8000-000000000002',
        employee_id: 'HR-2',
        email: 'A@EXAMPLE.COM',
        password_hash: 'x',
        first_name: 'C',
        last_name: 'D',
      }),
    ).rejects.toThrow(/uq_users_email/);
    await expect(
      db('users').insert({
        uuid: '00000000-0000-4000-8000-000000000003',
        employee_id: 'HR-1',
        email: 'c@example.com',
        password_hash: 'x',
        first_name: 'E',
        last_name: 'F',
      }),
    ).rejects.toThrow(/uq_users_employee_id/);

    const [rootId] = await db('folders').insert({
      uuid: '00000000-0000-4000-8000-0000000000f1',
      name: 'HR',
      library_type: 'department',
      department_id: dept.id,
      owner_id: userId,
      path: '/',
    });
    const child = {
      parent_id: rootId,
      library_type: 'department',
      department_id: dept.id,
      owner_id: userId,
      path: `/${rootId}/`,
    };
    await db('folders').insert({ ...child, uuid: '00000000-0000-4000-8000-0000000000f2', name: 'Policies' });
    // case-insensitive duplicate among live siblings is rejected
    await expect(
      db('folders').insert({ ...child, uuid: '00000000-0000-4000-8000-0000000000f3', name: 'POLICIES' }),
    ).rejects.toThrow(/uq_folders_sibling_name/);
    // ... but allowed once the original is in the recycle bin
    await db('folders')
      .where({ uuid: '00000000-0000-4000-8000-0000000000f2' })
      .update({ deleted_at: db.fn.now() });
    await db('folders').insert({ ...child, uuid: '00000000-0000-4000-8000-0000000000f3', name: 'POLICIES' });
    // department library folders must have a department
    await expect(
      db('folders').insert({
        ...child,
        uuid: '00000000-0000-4000-8000-0000000000f4',
        name: 'X',
        department_id: null,
      }),
    ).rejects.toThrow(/ck_folders_dept_lib/);
    // folder names cannot contain path separators
    await expect(
      db('folders').insert({ ...child, uuid: '00000000-0000-4000-8000-0000000000f5', name: '..\\evil' }),
    ).rejects.toThrow(/ck_folders_name/);

    // favourites must target exactly one of document/folder
    await expect(db('favourites').insert({ user_id: userId })).rejects.toThrow(/ck_favourites_target/);
    // ACL rows need exactly one principal
    await expect(
      db('document_permissions').insert({
        folder_id: rootId,
        principal_user_id: userId,
        principal_department_id: dept.id,
      }),
    ).rejects.toThrow(/ck_dp_principal/);
  });

  it('rolls back every migration cleanly', async () => {
    await db.migrate.rollback(migrationConfig, true);
    expect(await appTables(db, database)).toEqual([]);
    // and can migrate up again afterwards
    await db.migrate.latest(migrationConfig);
    expect(await appTables(db, database)).toEqual(EXPECTED_TABLES);
  });
});
