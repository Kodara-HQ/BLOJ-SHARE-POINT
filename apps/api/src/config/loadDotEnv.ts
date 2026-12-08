import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Loads configuration into process.env (real environment variables win).
 *
 * - `DMCS_ENV_FILE` set: that file, which must exist. On the server this is
 *   `C:\dmcs\config\api.env`, so secrets live outside the release folders (deploy/windows).
 * - otherwise: apps/api/.env if present (development).
 */
export function loadDotEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.DMCS_ENV_FILE?.trim();
  if (configured) {
    if (!path.isAbsolute(configured)) throw new Error('DMCS_ENV_FILE must be an absolute path');
    if (!existsSync(configured)) throw new Error(`DMCS_ENV_FILE not found: ${configured}`);
    process.loadEnvFile(configured);
    return configured;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/config or dist/config -> apps/api
  const file = path.resolve(here, '..', '..', '.env');
  if (existsSync(file)) {
    process.loadEnvFile(file);
    return file;
  }
  return null;
}
