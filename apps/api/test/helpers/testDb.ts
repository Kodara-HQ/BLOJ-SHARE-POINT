import { randomUUID } from 'node:crypto';
import { DEFAULT_DEPARTMENTS, type RoleCode } from '@dmcs/shared';
import { pino } from 'pino';
import { loadEnv } from '../../src/config/env.js';
import { createContext, type AppContext } from '../../src/context.js';
import { createDb, parseMysqlUrl, type Knex } from '../../src/db/knex.js';
import { migrationConfig } from '../../src/db/migrator.js';
import { seedReferenceData } from '../../src/db/seeds/referenceData.js';
import { MemoryMailer } from '../../src/lib/mailer.js';
import { encryptSecret } from '../../src/lib/crypto.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const hasTestDb = Boolean(TEST_DATABASE_URL);

/** Tables holding reference data that tests must not wipe. */
const REFERENCE_TABLES = new Set([
  'roles',
  'permissions',
  'role_permissions',
  'departments',
  'system_settings',
  'categories',
  'knex_migrations',
  'knex_migrations_lock',
]);

export async function openTestDb(): Promise<Knex> {
  const url = TEST_DATABASE_URL!;
  if (!parseMysqlUrl(url).database.endsWith('_test'))
    throw new Error('TEST_DATABASE_URL database name must end in _test');
  const db = createDb(url, { poolMax: 4, sslCaPath: process.env.DB_SSL_CA });
  await db.migrate.latest(migrationConfig);
  await seedReferenceData(db);
  return db;
}

/** Empties every non-reference table so each test starts clean. */
export async function resetData(db: Knex): Promise<void> {
  const { database } = parseMysqlUrl(TEST_DATABASE_URL!);
  const tables = (
    await db('information_schema.tables')
      .where({ table_schema: database, table_type: 'BASE TABLE' })
      .select<{ name: string }[]>({ name: 'table_name' })
  )
    .map((t) => t.name)
    .filter((t) => !REFERENCE_TABLES.has(t));
  await db.transaction(async (trx) => {
    await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
    // departments.head_user_id references users; clear it so users can be truncated.
    await trx('departments').update({ head_user_id: null });
    for (const t of tables) await trx.raw('TRUNCATE TABLE ??', [t]);
    // Tests may add departments or edit role permission sets: put the reference data back.
    await trx('departments')
      .whereNotIn(
        'code',
        DEFAULT_DEPARTMENTS.map((d) => d.code),
      )
      .delete();
    await trx('departments').update({ is_active: 1, storage_quota_bytes: null });
    await trx('role_permissions').delete();
    // Settings changed by one test (upload limit, external sharing…) must not leak into the next.
    await trx('system_settings').delete();
    await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
  });
  await seedReferenceData(db);
}

export function testContext(db: Knex): AppContext & { mailer: MemoryMailer } {
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    STORAGE_ROOT: process.platform === 'win32' ? 'C:\\dmcs-test-storage' : '/tmp/dmcs-test-storage',
    PUBLIC_BASE_URL: 'http://localhost:5173',
    JWT_ACCESS_SECRET: 'test-secret-'.padEnd(48, 'x'),
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    LOG_LEVEL: 'silent',
  });
  const mailer = new MemoryMailer();
  return { ...createContext(env, db, pino({ level: 'silent' }), { mailer }), mailer };
}

export interface TestUserOptions {
  employeeId?: string;
  email?: string;
  password?: string;
  firstName?: string;
  lastName?: string;
  roles?: { code: RoleCode; departmentCode?: string }[];
  departmentCode?: string;
  status?: 'pending' | 'active' | 'locked' | 'deactivated';
  mustChangePassword?: boolean;
  mfaSecret?: string;
  mfaKey?: Buffer;
}

export const DEFAULT_PASSWORD = 'violet-tractor-umbrella-42';

export async function createTestUser(db: Knex, opts: TestUserOptions = {}) {
  const departmentId = opts.departmentCode
    ? (await db('departments').where({ code: opts.departmentCode }).first<{ id: number }>('id')).id
    : null;
  const email = opts.email ?? `user-${randomUUID().slice(0, 8)}@example.com`;
  const employeeId = opts.employeeId ?? `T${randomUUID().slice(0, 8).toUpperCase()}`;
  const [id] = await db('users').insert({
    uuid: randomUUID(),
    employee_id: employeeId,
    email,
    password_hash: await hashPassword(opts.password ?? DEFAULT_PASSWORD),
    first_name: opts.firstName ?? 'Test',
    last_name: opts.lastName ?? 'User',
    department_id: departmentId,
    status: opts.status ?? 'active',
    must_change_password: opts.mustChangePassword ? 1 : 0,
    mfa_enabled: opts.mfaSecret ? 1 : 0,
    mfa_secret_enc: opts.mfaSecret && opts.mfaKey ? encryptSecret(opts.mfaSecret, opts.mfaKey) : null,
  });
  for (const role of opts.roles ?? [{ code: 'employee' as RoleCode }]) {
    const roleRow = await db('roles').where({ code: role.code }).first<{ id: number }>('id');
    const scopeDept = role.departmentCode
      ? (await db('departments').where({ code: role.departmentCode }).first<{ id: number }>('id')).id
      : null;
    await db('user_roles').insert({ user_id: id, role_id: roleRow.id, department_id: scopeDept });
  }
  return { id: id!, email, employeeId, password: opts.password ?? DEFAULT_PASSWORD };
}
