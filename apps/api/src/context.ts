import type { Knex } from 'knex';
import type { Env } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { createMailer, type Mailer } from './lib/mailer.js';
import { AuditService } from './modules/audit/audit.service.js';
import { TokenService } from './modules/auth/tokens.js';
import { SettingsService } from './modules/settings/settings.service.js';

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
}

export function createContext(
  env: Env,
  db: Knex,
  logger: Logger,
  overrides: Partial<AppContext> = {},
): AppContext {
  return {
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
  };
}
