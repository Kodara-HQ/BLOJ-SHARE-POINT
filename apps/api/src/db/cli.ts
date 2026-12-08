import { EMPLOYEE_ID_PATTERN, normalizeEmployeeId } from '@dmcs/shared';
import { randomUUID } from 'node:crypto';
import { loadEnv } from '../config/env.js';
import { loadDotEnv } from '../config/loadDotEnv.js';
import { randomToken } from '../lib/crypto.js';
import { createLogger } from '../lib/logger.js';
import { hashPassword } from '../modules/auth/passwords.js';
import { applyAppGrants } from './grants.js';
import { createDb, parseMysqlUrl } from './knex.js';
import { migrationConfig } from './migrator.js';
import { seedReferenceData } from './seeds/referenceData.js';

const commands = ['latest', 'rollback', 'rollback-all', 'status', 'seed', 'create-admin', 'grants'] as const;
type Command = (typeof commands)[number];

async function main(): Promise<void> {
  const command = process.argv[2] as Command | undefined;
  if (!command || !commands.includes(command)) {
    throw new Error(`Usage: db <${commands.join('|')}>
       db create-admin <employee id> <email> <first name> <last name>
       db grants <runtime user> [host]`);
  }
  loadDotEnv();
  const env = loadEnv();
  // Always report results, even when the API itself is configured to log only warnings.
  const logger = createLogger(
    env.LOG_LEVEL === 'debug' || env.LOG_LEVEL === 'trace' ? env.LOG_LEVEL : 'info',
  );
  // DDL runs as the migration user when configured (runtime user is DML-only).
  const db = createDb(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL, {
    poolMax: 1,
    sslCaPath: env.DB_SSL_CA,
    logger,
  });

  try {
    switch (command) {
      case 'latest': {
        const [batch, files] = (await db.migrate.latest(migrationConfig)) as [number, string[]];
        logger.info({ batch, applied: files }, files.length ? 'Migrations applied' : 'Already up to date');
        break;
      }
      case 'rollback':
      case 'rollback-all': {
        if (env.NODE_ENV === 'production' && command === 'rollback-all') {
          throw new Error('rollback-all is disabled in production');
        }
        const [batch, files] = (await db.migrate.rollback(migrationConfig, command === 'rollback-all')) as [
          number,
          string[],
        ];
        logger.info({ batch, rolledBack: files }, 'Rollback complete');
        break;
      }
      case 'status': {
        const [done, pending] = (await db.migrate.list(migrationConfig)) as [
          { name: string }[],
          { file: string }[],
        ];
        logger.info(
          { applied: done.map((m) => m.name), pending: pending.map((m) => m.file) },
          'Migration status',
        );
        break;
      }
      case 'create-admin': {
        const [rawEmployeeId, email, firstName, lastName] = process.argv.slice(3);
        const employeeId = normalizeEmployeeId(rawEmployeeId ?? '');
        if (
          !EMPLOYEE_ID_PATTERN.test(employeeId) ||
          !email ||
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
          !firstName ||
          !lastName
        ) {
          throw new Error('Usage: db create-admin <employee id> <email> <first name> <last name>');
        }
        if (await db('users').where({ email: email.toLowerCase() }).first('id')) {
          throw new Error(`A user with email ${email} already exists`);
        }
        if (await db('users').where({ employee_id: employeeId }).first('id')) {
          throw new Error(`A user with Employee ID ${employeeId} already exists`);
        }
        const role = await db('roles').where({ code: 'super_admin' }).first<{ id: number } | undefined>('id');
        if (!role) throw new Error('Roles are missing. Run the seed first: db seed');
        // One-time password; the user must change it (and enrol MFA) at first sign-in.
        const temporaryPassword = randomToken(15);
        await db.transaction(async (trx) => {
          const [userId] = await trx('users').insert({
            uuid: randomUUID(),
            employee_id: employeeId,
            email: email.toLowerCase(),
            password_hash: await hashPassword(temporaryPassword),
            first_name: firstName,
            last_name: lastName,
            status: 'active',
            must_change_password: 1,
          });
          await trx('user_roles').insert({ user_id: userId, role_id: role.id });
          await trx('activity_logs').insert({
            action: 'user.bootstrap_admin_created',
            entity_type: 'user',
            entity_id: userId,
            entity_label: email,
          });
        });
        process.stdout.write(
          [
            '',
            `Super Administrator created: ${email}`,
            `Employee ID (sign-in name): ${employeeId}`,
            `Temporary password (shown once): ${temporaryPassword}`,
            'Sign in with the Employee ID, then change the password and set up two-step verification when prompted.',
            '',
            '',
          ].join('\n'),
        );
        break;
      }
      case 'grants': {
        // Run as the migration user after each migration (docs/02 §6, docs/07).
        const [user, host = 'localhost'] = process.argv.slice(3);
        if (!user) throw new Error('Usage: db grants <runtime user> [host]');
        const { database } = parseMysqlUrl(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL);
        const n = await applyAppGrants(db, database, user, host);
        logger.info({ user, host, tables: n }, 'Runtime grants applied (activity_logs: SELECT, INSERT only)');
        break;
      }
      case 'seed': {
        await seedReferenceData(db);
        logger.info('Reference data seeded');
        break;
      }
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
