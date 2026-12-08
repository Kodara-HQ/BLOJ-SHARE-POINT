import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Loads apps/api/.env into process.env if present (real environment variables win). */
export function loadDotEnv(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/config or dist/config -> apps/api
  const file = path.resolve(here, '..', '..', '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
