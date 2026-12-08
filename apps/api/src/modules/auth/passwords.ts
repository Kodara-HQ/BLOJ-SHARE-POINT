import argon2 from 'argon2';

/** OWASP-recommended argon2id parameters (64 MiB, 3 passes, 4 lanes). */
const HASH_OPTIONS = { type: argon2.argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 4 } as const;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, HASH_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false; // malformed hash
  }
}

let dummyHash: Promise<string> | undefined;
/** Burns the same time as a real verification so unknown emails can't be detected by timing. */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-equalisation');
  await verifyPassword(await dummyHash, password);
}

/** Small blocklist of the most common passwords (NIST 800-63B: check against known-bad values). */
const COMMON = new Set([
  'password',
  'password1',
  'password123',
  'passw0rd',
  'qwerty',
  'qwerty123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  '111111',
  'abc123',
  'letmein',
  'welcome',
  'welcome1',
  'welcome123',
  'admin',
  'admin123',
  'administrator',
  'iloveyou',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'sunshine',
  'princess',
  'changeme',
  'company',
  'companydocuments',
  'sharepoint',
  'p@ssw0rd',
  'p@ssword',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
]);

export interface PasswordContext {
  email?: string;
  firstName?: string;
  lastName?: string;
}

/** Returns human-readable policy violations (empty = acceptable). */
export function passwordPolicyErrors(password: string, ctx: PasswordContext = {}): string[] {
  const errors: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) errors.push(`Use at least ${PASSWORD_MIN_LENGTH} characters.`);
  if (password.length > PASSWORD_MAX_LENGTH) errors.push(`Use at most ${PASSWORD_MAX_LENGTH} characters.`);
  const lower = password.toLowerCase();
  const stripped = lower.replace(/[^a-z0-9@]/g, '');
  if (COMMON.has(lower) || COMMON.has(stripped) || COMMON.has(stripped.replace(/\d+$/, ''))) {
    errors.push('This password is too common.');
  }
  if (/^(.)\1+$/.test(password)) errors.push('Do not repeat a single character.');
  const personal = [ctx.email?.split('@')[0], ctx.firstName, ctx.lastName]
    .filter((v): v is string => !!v && v.length >= 4)
    .map((v) => v.toLowerCase());
  if (personal.some((p) => lower.includes(p))) errors.push('Do not include your name or email address.');
  return errors;
}
