import fs from 'node:fs/promises';

/**
 * Magic-byte check: the file's leading bytes must match its (allow-listed) extension, so a renamed
 * executable or HTML page can't be stored as a ".pdf" or ".docx".
 */
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const ZIP_EMPTY = [0x50, 0x4b, 0x05, 0x06];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const startsWith = (buf: Buffer, sig: readonly number[], offset = 0) =>
  buf.length >= offset + sig.length && sig.every((b, i) => buf[offset + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** Signatures that must never appear at the start of a "text" file. */
const BINARY_SIGNATURES: readonly (readonly number[])[] = [
  ZIP,
  OLE,
  ascii('%PDF-'),
  ascii('MZ'),
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x89, 0x50, 0x4e, 0x47],
  [0xff, 0xd8, 0xff],
  ascii('GIF8'),
];

function looksLikeText(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  if (BINARY_SIGNATURES.some((sig) => startsWith(buf, sig))) return false;
  // Reject markup that browsers would render as a page (stored XSS via a ".txt").
  const head = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return !/^<(!doctype|html|script|svg|\?xml)/.test(head);
}

function odfMimetype(buf: Buffer): string | null {
  // ODF packages store an uncompressed "mimetype" entry first (local header is 30 bytes).
  if (!startsWith(buf, ZIP) || buf.toString('latin1', 30, 38) !== 'mimetype') return null;
  const end = buf.indexOf(Buffer.from(ZIP), 38);
  return buf.toString('latin1', 38, end > 0 ? end : 38 + 80);
}

export function matchesMagic(extension: string, head: Buffer): boolean {
  switch (extension) {
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return startsWith(head, ZIP) && odfMimetype(head) === null;
    case 'odt':
      return odfMimetype(head)?.startsWith('application/vnd.oasis.opendocument.text') ?? false;
    case 'ods':
      return odfMimetype(head)?.startsWith('application/vnd.oasis.opendocument.spreadsheet') ?? false;
    case 'odp':
      return odfMimetype(head)?.startsWith('application/vnd.oasis.opendocument.presentation') ?? false;
    case 'zip':
      return startsWith(head, ZIP) || startsWith(head, ZIP_EMPTY);
    case 'doc':
    case 'xls':
    case 'ppt':
      return startsWith(head, OLE);
    case 'pdf':
      return startsWith(head, ascii('%PDF-'));
    case 'rtf':
      return startsWith(head, ascii('{\\rtf'));
    case 'png':
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpg':
    case 'jpeg':
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case 'gif':
      return startsWith(head, ascii('GIF87a')) || startsWith(head, ascii('GIF89a'));
    case 'txt':
    case 'csv':
      return looksLikeText(head);
    default:
      return false;
  }
}

export const SNIFF_BYTES = 4096;

export async function readHead(filePath: string, bytes = SNIFF_BYTES): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
