import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDotEnv } from './loadDotEnv.js';

describe('loadDotEnv', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dmcs-env-'));
  afterEach(() => {
    delete process.env.DMCS_TEST_FROM_FILE;
  });

  it('loads DMCS_ENV_FILE when set (the server keeps secrets outside the release folder)', () => {
    const file = path.join(dir, 'api.env');
    writeFileSync(file, 'DMCS_TEST_FROM_FILE=server-config\n');
    expect(loadDotEnv({ DMCS_ENV_FILE: file })).toBe(file);
    expect(process.env.DMCS_TEST_FROM_FILE).toBe('server-config');
    rmSync(file);
  });

  it('refuses a relative or missing DMCS_ENV_FILE instead of starting unconfigured', () => {
    expect(() => loadDotEnv({ DMCS_ENV_FILE: 'config/api.env' })).toThrow(/absolute/);
    expect(() => loadDotEnv({ DMCS_ENV_FILE: path.join(dir, 'missing.env') })).toThrow(/not found/);
  });
});
