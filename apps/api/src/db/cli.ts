import { loadEnv } from '../config/env.js';
import { loadDotEnv } from '../config/loadDotEnv.js';
import { createLogger } from '../lib/logger.js';
import { createDb } from './knex.js';
import { migrationConfig } from './migrator.js';
import { seedReferenceData } from './seeds/referenceData.js';

const commands = ['latest', 'rollback', 'rollback-all', 'status', 'seed'] as const;
type Command = (typeof commands)[number];

async function main(): Promise<void> {
  const command = process.argv[2] as Command | undefined;
  if (!command || !commands.includes(command)) {
    throw new Error(`Usage: db <${commands.join('|')}>`);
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
