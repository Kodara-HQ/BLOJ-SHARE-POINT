import { existsSync } from 'node:fs';
import path from 'node:path';

// Local runs: pick up TEST_DATABASE_URL from apps/api/.env (CI sets it in the environment).
const file = path.resolve(import.meta.dirname, '..', '.env');
if (existsSync(file) && !process.env.CI) process.loadEnvFile(file);
