import { DEFAULT_DEPARTMENTS } from '@dmcs/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { loadDotEnv } from './config/loadDotEnv.js';
import { createContext } from './context.js';
import { createDb } from './db/knex.js';
import { createLogger } from './lib/logger.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { checkStorageWritable, ensureStorageLayout } from './modules/storage/paths.js';
import { meRouter } from './modules/users/me.routes.js';
import { usersAdminRouter } from './modules/users/users.admin.routes.js';
import { orgRouter } from './modules/org/org.routes.js';
import { libraryRouter } from './modules/library/library.routes.js';
import { sharingRouter } from './modules/sharing/sharing.routes.js';
import { APP_VERSION } from './version.js';

async function main(): Promise<void> {
  loadDotEnv();
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const db = createDb(env.DATABASE_URL, { poolMax: env.DB_POOL_MAX, sslCaPath: env.DB_SSL_CA, logger });

  const ctx = createContext(env, db, logger);
  if (!env.CLAMAV_ENABLED)
    logger.warn('CLAMAV_ENABLED=false: uploads are NOT scanned for malware (development only)');

  await ensureStorageLayout(
    env.STORAGE_ROOT,
    DEFAULT_DEPARTMENTS.map((d) => d.code),
  );

  const app = createApp({
    env,
    logger,
    version: APP_VERSION,
    routers: [
      authRouter(ctx),
      meRouter(ctx),
      usersAdminRouter(ctx),
      orgRouter(ctx),
      libraryRouter(ctx),
      sharingRouter(ctx),
    ],
    readinessChecks: {
      database: async () => {
        await db.raw('SELECT 1');
      },
      storage: () => checkStorageWritable(env.STORAGE_ROOT),
      ...(env.CLAMAV_ENABLED ? { malwareScanner: () => ctx.scanner.ping() } : {}),
    },
  });

  const server = app.listen(env.PORT, env.HOST, () => {
    logger.info({ host: env.HOST, port: env.PORT, version: APP_VERSION }, 'DMCS API listening');
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    server.close(() => {
      db.destroy().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'Unhandled promise rejection'));
}

main().catch((err: unknown) => {
  // Logger may not exist yet (e.g. invalid env) -> plain stderr.
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
