import { extensionOf } from '@dmcs/shared';

/** Characters the folders/documents CHECK constraints reject, plus control characters. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what we reject
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
export const MAX_NAME = 255;

/**
 * Turns a client-supplied filename into a safe display name. The on-disk name never uses it
 * (blobs are stored as v0001-<random>.<ext> under the document UUID).
 */
export function sanitizeFilename(raw: string): string {
  // Browsers percent-encode these three characters in multipart filenames (WHATWG HTML).
  const decoded = raw.replace(/%22/g, '"').replace(/%0[ad]/gi, ' ');
  const base = decoded.split(/[\\/]/).pop() ?? '';
  let name = base
    .normalize('NFC')
    .replace(ILLEGAL, '_')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (name.length > MAX_NAME) {
    const ext = extensionOf(name);
    const keep = ext ? MAX_NAME - ext.length - 1 : MAX_NAME;
    name = ext ? `${name.slice(0, keep).trimEnd()}.${ext}` : name.slice(0, keep);
  }
  return name;
}

/** Validation rule for names typed by users (folders, renames). Returns an error message or null. */
export function nameProblem(name: string): string | null {
  if (name.length === 0) return 'Enter a name';
  if (name.length > MAX_NAME) return `Names can be at most ${MAX_NAME} characters`;
  if (name === '.' || name === '..') return 'That name is reserved';
  if (new RegExp(ILLEGAL.source).test(name))
    return 'Names can’t contain < > : " / \\ | ? * or control characters';
  if (/[. ]$/.test(name)) return 'Names can’t end with a dot or a space';
  return null;
}

/** "Report.docx" → "Report (2).docx" for the n-th alternative. */
export function numberedName(name: string, n: number): string {
  const ext = extensionOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  const suffix = ` (${n})`;
  const room = MAX_NAME - suffix.length - (ext ? ext.length + 1 : 0);
  return `${stem.slice(0, room)}${suffix}${ext ? `.${ext}` : ''}`;
}

/** Approximates MySQL's utf8mb4_0900_ai_ci equality (case- and accent-insensitive). */
export const foldName = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/**
 * First of name, "name (1)", "name (2)", … not in `taken`. The unique keys stay the final
 * authority: callers retry on a duplicate-key error.
 */
export function firstFreeName(name: string, taken: Iterable<string>, start = 0): string {
  const folded = new Set([...taken].map(foldName));
  for (let n = start; n < 10_000; n++) {
    const candidate = n === 0 ? name : numberedName(name, n);
    if (!folded.has(foldName(candidate))) return candidate;
  }
  throw new Error('No free name');
}
