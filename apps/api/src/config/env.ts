import path from 'node:path';
import { z } from 'zod';

const mysqlUrl = z
  .string()
  .url()
  .refine((v) => v.startsWith('mysql://'), 'must be a mysql:// URL');

/** Treats empty strings (e.g. `SMTP_HOST=` in .env) as "not set". */
const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    PUBLIC_BASE_URL: z.string().url().default('http://localhost:5173'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: mysqlUrl,
    MIGRATION_DATABASE_URL: mysqlUrl.optional(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    /** General API requests per minute per client address (sign-in has its own, stricter limit). */
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(60).max(100_000).default(300),
    /** MySQL's CA certificate (ca.pem in the MySQL data directory). Enables verified TLS to the database. */
    DB_SSL_CA: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((p) => path.isAbsolute(p), 'must be an absolute path')
        .optional(),
    ),
    APP_NAME: z.string().min(1).default('Company Documents'),

    // Authentication
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    MFA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 random bytes, base64-encoded'),

    // Email (password reset, notifications)
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('false'))
      .transform((v) => v === 'true'),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    MAIL_FROM: z.string().min(3).default('Company Documents <no-reply@localhost>'),

    STORAGE_ROOT: z
      .string()
      .min(1)
      .refine((p) => path.isAbsolute(p), 'must be an absolute path'),

    // Malware scanning of uploads (ClamAV clamd over TCP). Uploads fail closed when it is down.
    CLAMAV_ENABLED: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('true'))
      .transform((v) => v === 'true'),
    CLAMAV_HOST: z.string().min(1).default('127.0.0.1'),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),

    // ONLYOFFICE Docs (docs/01 §3.4, §4). Off until a Document Server is available.
    ONLYOFFICE_ENABLED: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('false'))
      .transform((v) => v === 'true'),
    /** Where browsers load the editor from (api.js lives under it). Same-origin path behind Caddy. */
    ONLYOFFICE_PUBLIC_PATH: z.string().min(1).default('/office/'),
    /** How the API reaches the Document Server. Edited files are only ever downloaded from this origin. */
    ONLYOFFICE_INTERNAL_URL: z.string().url().default('http://127.0.0.1:8085'),
    ONLYOFFICE_JWT_SECRET: optionalString,
    ONLYOFFICE_JWT_HEADER: z.string().min(1).default('AuthorizationJwt'),
    /** Base URL the Document Server uses to reach the API's internal listener. */
    API_INTERNAL_URL_FOR_ONLYOFFICE: z.string().url().default('http://127.0.0.1:4001'),
    /** Internal listener for the Document Server only (file download + save callback). */
    INTERNAL_HOST: z.string().min(1).default('127.0.0.1'),
    INTERNAL_PORT: z.coerce.number().int().min(1).max(65535).default(4001),

    /** Shared secret the backup scripts send with their run reports (deploy/backup). Unset = reports refused. */
    BACKUP_REPORT_TOKEN: z.preprocess(
      emptyToUndefined,
      z.string().min(32, 'must be at least 32 characters').optional(),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DB_SSL_CA) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_SSL_CA'],
        message: 'is required in production (verified TLS to MySQL)',
      });
    }
    if (env.NODE_ENV === 'production' && !env.CLAMAV_ENABLED) {
      ctx.addIssue({ code: 'custom', path: ['CLAMAV_ENABLED'], message: 'must be true in production' });
    }
    if (env.ONLYOFFICE_ENABLED && (env.ONLYOFFICE_JWT_SECRET?.length ?? 0) < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['ONLYOFFICE_JWT_SECRET'],
        message: 'must be at least 32 characters when ONLYOFFICE_ENABLED=true',
      });
    }
    if (env.NODE_ENV === 'production' && !env.PUBLIC_BASE_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['PUBLIC_BASE_URL'], message: 'must use https in production' });
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvError';
  }
}

/** Validates configuration. Error messages name the variable but never echo its value. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}
