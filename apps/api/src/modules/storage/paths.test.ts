import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  StoragePathError,
  ensureStorageLayout,
  resolveInsideRoot,
  versionBlobRelativePath,
} from './paths.js';

const root = path.join(os.tmpdir(), 'dmcs-storage-test');

describe('resolveInsideRoot', () => {
  it('resolves normal relative paths inside the root', () => {
    expect(resolveInsideRoot(root, 'Documents/HR/x.docx')).toBe(path.join(root, 'Documents', 'HR', 'x.docx'));
  });

  it.each([
    '../outside.txt',
    'Documents/../../outside.txt',
    '..\\..\\Windows\\win.ini',
    'Documents/HR/../../../etc/passwd',
    '.',
    '',
  ])('rejects traversal or root itself: %j', (p) => {
    expect(() => resolveInsideRoot(root, p)).toThrow(StoragePathError);
  });

  it.each(['/etc/passwd', 'C:\\Windows\\win.ini', 'c:relative', 'Documents/a\0.txt'])(
    'rejects absolute / drive / NUL paths: %j',
    (p) => {
      expect(() => resolveInsideRoot(root, p)).toThrow(StoragePathError);
    },
  );

  it('does not accept sibling directories sharing the root prefix', () => {
    expect(() => resolveInsideRoot(root, `../${path.basename(root)}-evil/file`)).toThrow(StoragePathError);
  });
});

describe('versionBlobRelativePath', () => {
  const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

  it('builds the write-once layout', () => {
    expect(versionBlobRelativePath('HR', uuid, 3, 'docx')).toMatch(
      new RegExp(`^Documents/HR/${uuid}/v0003-[0-9a-f]{12}\\.docx$`),
    );
    expect(versionBlobRelativePath('PERSONAL/42', uuid, 1, 'pdf')).toMatch(/^Documents\/PERSONAL\/42\//);
  });

  it('generates unique names for the same version number', () => {
    expect(versionBlobRelativePath('FIN', uuid, 1, 'xlsx')).not.toBe(
      versionBlobRelativePath('FIN', uuid, 1, 'xlsx'),
    );
  });

  it.each([
    ['../HR', uuid, 1, 'docx'],
    ['hr', uuid, 1, 'docx'],
    ['PERSONAL', uuid, 1, 'docx'],
    ['PERSONAL/../1', uuid, 1, 'docx'],
    ['HR', '../../x', 1, 'docx'],
    ['HR', uuid, 0, 'docx'],
    ['HR', uuid, 1, 'docx/../../x'],
    ['HR', uuid, 1, 'DOCX'],
  ] as const)('rejects unsafe input %j', (area, id, n, ext) => {
    expect(() => versionBlobRelativePath(area, id, n, ext)).toThrow(StoragePathError);
  });
});

describe('ensureStorageLayout', () => {
  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('creates the directory tree idempotently', async () => {
    await ensureStorageLayout(root, ['HR', 'FIN']);
    await ensureStorageLayout(root, ['HR', 'FIN']);
    for (const dir of [
      'Documents/HR',
      'Documents/FIN',
      'Documents/COMPANY',
      'Documents/PERSONAL',
      'Temporary/uploads',
      'Temporary/quarantine',
      'Temporary/onlyoffice',
      'Backups/mysql',
      'Logs/api',
    ]) {
      const stat = await fs.stat(path.join(root, dir));
      expect(stat.isDirectory()).toBe(true);
    }
  });

  it('refuses invalid department codes', async () => {
    await expect(ensureStorageLayout(root, ['../evil'])).rejects.toThrow(StoragePathError);
  });
});
