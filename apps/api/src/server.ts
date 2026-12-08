import { DEFAULT_DEPARTMENTS } from '@dmcs/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { loadDotEnv } from './config/loadDotEnv.js';
import { createContext } from './context.js';
import { createDb } from './db/knex.js';
import { createLogger } from './lib/logger.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { backupReportRouter } from './modules/admin/backupReport.routes.js';
import { applyRetentionPolicies } from './modules/admin/retention.service.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';
import { cleanTemporaryFiles, purgeRecycleBin } from './modules/jobs/maintenance.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { checkStorageWritable, ensureStorageLayout } from './modules/storage/paths.js';
import { meRouter } from './modules/users/me.routes.js';
import { usersAdminRouter } from './modules/users/users.admin.routes.js';
import { orgRouter } from './modules/org/org.routes.js';
import { libraryRouter } from './modules/library/library.routes.js';
import { sharingRouter } from './modules/sharing/sharing.routes.js';
import { approvalsRouter } from './modules/approvals/approvals.routes.js';
import { remindOverdueApprovals } from './modules/approvals/reminders.job.js';
import { startJobs } from './modules/jobs/scheduler.js';
import { sendNotificationEmails } from './modules/notifications/email.job.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { createSocketServer } from './modules/realtime/socket.server.js';
import {
  createInternalApp,
  createOnlyofficeService,
  onlyofficeRouter,
} from './modules/onlyoffice/onlyoffice.routes.js';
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

  if (!env.ONLYOFFICE_ENABLED) logger.info('ONLYOFFICE_ENABLED=false: online editing is turned off');
  const onlyoffice = createOnlyofficeService(ctx);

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
      onlyofficeRouter(ctx, onlyoffice),
      approvalsRouter(ctx),
      notificationsRouter(ctx),
      dashboardRouter(ctx),
      adminRouter(ctx),
      backupReportRouter(ctx),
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
  // Live notifications and document updates (docs/04 §4).
  const io = createSocketServer(server, ctx);
  const stopJobs = startJobs(
    [
      { name: 'notification-emails', everyMs: 60_000, run: () => sendNotificationEmails(ctx) },
      { name: 'approval-reminders', everyMs: 5 * 60_000, run: () => remindOverdueApprovals(ctx) },
      { name: 'retention-policies', everyMs: 60 * 60_000, run: () => applyRetentionPolicies(ctx) },
      { name: 'recycle-bin-purge', everyMs: 60 * 60_000, run: () => purgeRecycleBin(ctx) },
      { name: 'temporary-cleanup', everyMs: 60 * 60_000, run: () => cleanTemporaryFiles(ctx) },
    ],
    logger,
  );

  // The Document Server's private entrance (file download + save callback). Never proxied.
  const internal = env.ONLYOFFICE_ENABLED
    ? createInternalApp(ctx, onlyoffice).listen(env.INTERNAL_PORT, env.INTERNAL_HOST, () => {
        logger.info({ host: env.INTERNAL_HOST, port: env.INTERNAL_PORT }, 'ONLYOFFICE internal listener up');
      })
    : null;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    internal?.close();
    stopJobs();
    void io.close();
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
