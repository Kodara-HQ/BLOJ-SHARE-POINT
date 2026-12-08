import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from './env.js';

const base = {
  DATABASE_URL: 'mysql://app:secret-pw@127.0.0.1:3306/dmcs',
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

  it('requires https in production', () => {
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', PUBLIC_BASE_URL: 'http://documents.example.com' }),
    ).toThrow(/PUBLIC_BASE_URL: must use https/);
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
