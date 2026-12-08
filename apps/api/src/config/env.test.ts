import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from './env.js';

const base = {
  DATABASE_URL: 'mysql://app:secret-pw@127.0.0.1:3306/dmcs',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  STORAGE_ROOT: process.platform === 'win32' ? 'D:\\CompanyWorkspace' : '/srv/dmcs',
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv({ ...base });
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 4000, HOST: '127.0.0.1', DB_POOL_MAX: 10 });
  });

  it('rejects a missing DATABASE_URL and relative storage root', () => {
    expect(() => loadEnv({ STORAGE_ROOT: 'relative/path' })).toThrow(EnvError);
    try {
      loadEnv({ STORAGE_ROOT: 'relative/path' });
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('DATABASE_URL');
      expect(msg).toContain('STORAGE_ROOT: must be an absolute path');
    }
  });

  it('requires https and verified database TLS in production', () => {
    const ca = process.platform === 'win32' ? 'C:\\mysql\\ca.pem' : '/etc/mysql/ca.pem';
    const prod = { ...base, NODE_ENV: 'production' };
    expect(() =>
      loadEnv({ ...prod, PUBLIC_BASE_URL: 'http://documents.example.com', DB_SSL_CA: ca }),
    ).toThrow(/PUBLIC_BASE_URL: must use https/);
    expect(() => loadEnv({ ...prod, PUBLIC_BASE_URL: 'https://documents.example.com' })).toThrow(
      /DB_SSL_CA: is required in production/,
    );
    expect(
      loadEnv({ ...prod, PUBLIC_BASE_URL: 'https://documents.example.com', DB_SSL_CA: ca }).DB_SSL_CA,
    ).toBe(ca);
  });

  it('treats empty optional values as unset and validates auth secrets', () => {
    const env = loadEnv({ ...base, SMTP_HOST: '', DB_SSL_CA: '' });
    expect(env.SMTP_HOST).toBeUndefined();
    expect(env.DB_SSL_CA).toBeUndefined();
    expect(env.SMTP_SECURE).toBe(false);
    expect(() => loadEnv({ ...base, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadEnv({ ...base, MFA_ENCRYPTION_KEY: 'abc' })).toThrow(/MFA_ENCRYPTION_KEY/);
  });

  it('rejects non-mysql URLs and never echoes secret values', () => {
    try {
      loadEnv({ ...base, DATABASE_URL: 'postgres://u:topsecret@h/db' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toContain('DATABASE_URL');
      expect((err as Error).message).not.toContain('topsecret');
    }
  });
});
