import path from 'node:path';
import { z } from 'zod';

const mysqlUrl = z
  .string()
  .url()
  .refine((v) => v.startsWith('mysql://'), 'must be a mysql:// URL');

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
    /** MySQL's CA certificate (ca.pem in the MySQL data directory). Enables verified TLS to the database. */
    DB_SSL_CA: z
      .string()
      .refine((p) => path.isAbsolute(p), 'must be an absolute path')
      .optional(),
    STORAGE_ROOT: z
      .string()
      .min(1)
      .refine((p) => path.isAbsolute(p), 'must be an absolute path'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DB_SSL_CA) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_SSL_CA'],
        message: 'is required in production (verified TLS to MySQL)',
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
