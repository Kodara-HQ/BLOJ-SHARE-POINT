import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEPARTMENT_CODE_PATTERN } from '@dmcs/shared';

/** Fixed directory layout under STORAGE_ROOT (docs/07 §3). */
export const STORAGE_DIRS = {
  documents: 'Documents',
  uploads: 'Temporary/uploads',
  quarantine: 'Temporary/quarantine',
  onlyoffice: 'Temporary/onlyoffice',
  mysqlBackups: 'Backups/mysql',
  logs: 'Logs/api',
} as const;

export class StoragePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoragePathError';
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTENSION_PATTERN = /^[a-z0-9]{1,10}$/;

function normaliseForCompare(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/**
 * Resolves a path relative to the storage root and guarantees the result stays strictly inside it.
 * Every filesystem operation on document storage must go through this function.
 */
export function resolveInsideRoot(root: string, relativePath: string): string {
  if (relativePath.includes('\0')) throw new StoragePathError('Path contains a NUL byte');
  // Stored paths always use forward slashes. A backslash is a separator on Windows but a plain
  // filename character on Linux, so reject it everywhere to behave identically on both.
  if (relativePath.includes('\\')) throw new StoragePathError('Backslashes are not allowed in storage paths');
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) {
    throw new StoragePathError('Absolute paths are not allowed');
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, relativePath);
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (!normaliseForCompare(resolved).startsWith(normaliseForCompare(rootWithSep))) {
    throw new StoragePathError('Path escapes the storage root');
  }
  return resolved;
}

/** Storage areas: department code, COMPANY, or PERSONAL/<userId>. */
export function assertStorageArea(area: string): void {
  if (area === 'COMPANY') return;
  if (/^PERSONAL\/[1-9][0-9]{0,9}$/.test(area)) return;
  if (DEPARTMENT_CODE_PATTERN.test(area) && area !== 'PERSONAL') return;
  throw new StoragePathError(`Invalid storage area "${area}"`);
}

/**
 * Builds the write-once relative path for a document version (ADR-7):
 *   Documents/<area>/<document-uuid>/v0003-<12 hex>.<ext>
 * Uses forward slashes so the value stored in MySQL is platform independent.
 */
export function versionBlobRelativePath(
  area: string,
  documentUuid: string,
  versionNumber: number,
  extension: string,
): string {
  assertStorageArea(area);
  if (!UUID_PATTERN.test(documentUuid)) throw new StoragePathError('Invalid document UUID');
  if (!Number.isInteger(versionNumber) || versionNumber < 1 || versionNumber > 9999) {
    throw new StoragePathError('Invalid version number');
  }
  if (!EXTENSION_PATTERN.test(extension)) throw new StoragePathError('Invalid extension');
  const suffix = randomBytes(6).toString('hex');
  return `${STORAGE_DIRS.documents}/${area}/${documentUuid}/v${String(versionNumber).padStart(4, '0')}-${suffix}.${extension}`;
}

/** Creates the storage directory layout (idempotent) and verifies it is writable. */
export async function ensureStorageLayout(root: string, departmentCodes: readonly string[]): Promise<void> {
  const dirs = [
    ...Object.values(STORAGE_DIRS),
    `${STORAGE_DIRS.documents}/COMPANY`,
    `${STORAGE_DIRS.documents}/PERSONAL`,
    ...departmentCodes.map((code) => {
      assertStorageArea(code);
      return `${STORAGE_DIRS.documents}/${code}`;
    }),
  ];
  await fs.mkdir(path.resolve(root), { recursive: true });
  for (const dir of dirs) {
    await fs.mkdir(resolveInsideRoot(root, dir), { recursive: true });
  }
  await checkStorageWritable(root);
}

export async function checkStorageWritable(root: string): Promise<void> {
  await fs.access(resolveInsideRoot(root, STORAGE_DIRS.uploads), fsConstants.R_OK | fsConstants.W_OK);
}
