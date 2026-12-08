import type { Knex } from 'knex';
import type { Env } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { createMailer, type Mailer } from './lib/mailer.js';
import { AuditService } from './modules/audit/audit.service.js';
import { TokenService } from './modules/auth/tokens.js';
import { ClamdScanner, DisabledScanner, type VirusScanner } from './modules/library/scanner.js';
import { StorageService } from './modules/library/storage.service.js';
import { SettingsService } from './modules/settings/settings.service.js';
import { ActivityNotifier } from './modules/notifications/activity.notifier.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { RealtimeHub } from './modules/realtime/realtime.hub.js';

/** Shared services handed to every module. Built once at boot (or per test). */
export interface AppContext {
  env: Env;
  db: Knex;
  logger: Logger;
  mailer: Mailer;
  settings: SettingsService;
  audit: AuditService;
  tokens: TokenService;
  mfaKey: Buffer;
  storage: StorageService;
  scanner: VirusScanner;
  /** Socket.IO push; a no-op until the socket server attaches (docs/04 §4). */
  realtime: RealtimeHub;
  notifications: NotificationsService;
  /** Notification rules for library and sharing activity. */
  activity: ActivityNotifier;
}

export function createContext(
  env: Env,
  db: Knex,
  logger: Logger,
  overrides: Partial<AppContext> = {},
): AppContext {
  const realtime = overrides.realtime ?? new RealtimeHub();
  const ctx: Omit<AppContext, 'activity'> & { activity?: ActivityNotifier } = {
    env,
    db,
    logger,
    mailer:
      overrides.mailer ??
      createMailer(
        {
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_SECURE,
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
          from: env.MAIL_FROM,
        },
        logger,
        env.NODE_ENV,
      ),
    settings: overrides.settings ?? new SettingsService(db),
    audit: overrides.audit ?? new AuditService(db, logger),
    tokens: overrides.tokens ?? new TokenService(env.JWT_ACCESS_SECRET, env.ACCESS_TOKEN_TTL_SECONDS),
    mfaKey: overrides.mfaKey ?? Buffer.from(env.MFA_ENCRYPTION_KEY, 'base64'),
    storage: overrides.storage ?? new StorageService(env.STORAGE_ROOT),
    scanner:
      overrides.scanner ??
      (env.CLAMAV_ENABLED
        ? new ClamdScanner(env.CLAMAV_HOST, env.CLAMAV_PORT, env.CLAMAV_TIMEOUT_MS)
        : new DisabledScanner()),
    realtime,
    notifications: overrides.notifications ?? new NotificationsService(db, realtime),
  };
  ctx.activity = overrides.activity ?? new ActivityNotifier(ctx as AppContext);
  return ctx as AppContext;
}
