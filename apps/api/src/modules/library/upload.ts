import busboy from 'busboy';
import type { Request } from 'express';
import type { Readable } from 'node:stream';
import { badRequest } from '../../lib/errors.js';

export const MAX_FILES_PER_REQUEST = 20;

export interface IncomingFile {
  filename: string;
  stream: Readable;
}

/**
 * Streams a multipart/form-data request, calling `onFile` for each file part in turn (never
 * buffering a whole file in memory). Non-file fields are ignored: options travel in the query
 * string so they are known before the first byte of a file arrives.
 */
export function parseMultipart(
  req: Request,
  onFile: (file: IncomingFile) => Promise<void>,
  maxFiles = MAX_FILES_PER_REQUEST,
): Promise<{ count: number; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const type = req.headers['content-type'] ?? '';
    if (!type.toLowerCase().startsWith('multipart/form-data')) {
      reject(badRequest('MULTIPART_REQUIRED', 'Send files as multipart/form-data'));
      return;
    }
    let bb: busboy.Busboy;
    try {
      bb = busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        limits: { files: maxFiles, fields: 20, fieldSize: 10_000, parts: maxFiles + 20, headerPairs: 50 },
      });
    } catch {
      reject(badRequest('MULTIPART_INVALID', 'Malformed multipart request'));
      return;
    }
    let chain = Promise.resolve();
    let count = 0;
    let failed: unknown;
    let tooMany = false;
    bb.on('file', (_field, stream, info) => {
      count++;
      chain = chain.then(async () => {
        if (failed) {
          stream.resume();
          return;
        }
        try {
          await onFile({ filename: info.filename ?? '', stream });
        } catch (err) {
          failed = err;
          stream.resume();
        }
      });
    });
    bb.on('filesLimit', () => {
      tooMany = true;
    });
    bb.on('error', () => reject(badRequest('MULTIPART_INVALID', 'Malformed multipart request')));
    bb.on('close', () => {
      chain.then(() => {
        if (failed) reject(failed);
        else resolve({ count, truncated: tooMany });
      }, reject);
    });
    req.pipe(bb);
  });
}
