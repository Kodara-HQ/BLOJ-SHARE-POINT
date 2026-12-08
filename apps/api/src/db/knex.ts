import { readFileSync } from 'node:fs';
import knexFactory, { type Knex } from 'knex';

export type { Knex };

import type { Logger } from '../lib/logger.js';

export interface DbOptions {
  poolMax?: number;
  /**
   * Path to MySQL's CA certificate. When set, the connection uses TLS and verifies the server
   * against this CA. MySQL 8.4's default caching_sha2_password authentication needs TLS unless
   * the server's login cache happens to be warm (it is emptied on every MySQL restart).
   */
  sslCaPath?: string;
  /** Routes Knex driver warnings/errors into the structured logger instead of the console. */
  logger?: Logger;
}

/** Parses mysql://user:pass@host:port/database without logging credentials. */
export function parseMysqlUrl(url: string): Knex.MySql2ConnectionConfig & { database: string } {
  const u = new URL(url);
  if (u.protocol !== 'mysql:') throw new Error('Database URL must use the mysql:// scheme');
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!database) throw new Error('Database URL must include a database name');
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
  };
}

export function createDb(url: string, options: DbOptions = {}): Knex {
  const log = options.logger?.child({ component: 'knex' });
  return knexFactory({
    client: 'mysql2',
    ...(log && {
      log: {
        warn: (msg: unknown) => log.warn({ detail: String(msg) }, 'Knex warning'),
        error: (msg: unknown) => log.error({ detail: String(msg) }, 'Knex error'),
        deprecate: (method: string, alt: string) => log.warn({ method, alt }, 'Knex deprecation'),
        debug: (msg: unknown) => log.debug({ detail: msg }, 'Knex debug'),
      },
    }),
    connection: {
      ...parseMysqlUrl(url),
      charset: 'utf8mb4',
      timezone: 'Z', // all DATETIME/TIMESTAMP values are UTC
      supportBigNumbers: true,
      bigNumberStrings: false,
      dateStrings: false,
      ...(options.sslCaPath && {
        ssl: { ca: readFileSync(options.sslCaPath, 'utf8'), rejectUnauthorized: true },
      }),
    },
    pool: {
      min: 0,
      max: options.poolMax ?? 10,
      afterCreate: (
        conn: { query: (sql: string, cb: (err: Error | null) => void) => void },
        done: (err: Error | null, conn: unknown) => void,
      ) => {
        conn.query("SET time_zone = '+00:00'", (err) => done(err, conn));
      },
    },
  });
}
