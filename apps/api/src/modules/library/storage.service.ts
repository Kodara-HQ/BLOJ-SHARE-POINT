import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../../lib/errors.js';
import { resolveInsideRoot, STORAGE_DIRS, versionBlobRelativePath } from '../storage/paths.js';

export class FileTooLargeError extends Error {
  constructor(public readonly limit: number) {
    super('File is larger than the upload limit');
    this.name = 'FileTooLargeError';
  }
}

export interface ReceivedFile {
  tempPath: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * The only code that touches document storage (docs/04 §5). Every path goes through
 * resolveInsideRoot; blobs are written to Temporary/ first and renamed into place (write-once).
 */
export class StorageService {
  constructor(private readonly root: string) {}

  private abs(relative: string): string {
    try {
      return resolveInsideRoot(this.root, relative);
    } catch (err) {
      throw new AppError(500, 'STORAGE_PATH_VIOLATION', 'Storage path rejected', {
        reason: (err as Error).message,
      });
    }
  }

  private tempFile(): string {
    return this.abs(`${STORAGE_DIRS.uploads}/${randomUUID()}.part`);
  }

  /** Streams `source` into a temporary file, hashing as it goes and stopping at `maxBytes`. */
  async receive(source: Readable, maxBytes: number): Promise<ReceivedFile> {
    const tempPath = this.tempFile();
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new FileTooLargeError(maxBytes));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(source, meter, createWriteStream(tempPath, { flags: 'wx' }));
    } catch (err) {
      await this.discard(tempPath);
      // Keep draining the request so the rest of a multipart body can still be parsed.
      source.resume();
      throw err;
    }
    return { tempPath, sizeBytes: size, sha256: hash.digest('hex') };
  }

  /** Moves a received (and checked) temp file into its final, write-once location. */
  async commitVersionBlob(
    tempPath: string,
    target: { area: string; documentUuid: string; versionNumber: number; extension: string },
  ): Promise<string> {
    const relative = versionBlobRelativePath(
      target.area,
      target.documentUuid,
      target.versionNumber,
      target.extension,
    );
    const finalPath = this.abs(relative);
    this.assertTemp(tempPath);
    await fs.mkdir(path.dirname(finalPath), { recursive: true });
    await fs.rename(tempPath, finalPath);
    return relative;
  }

  /** Copies an existing blob to a new temp file (for copy / restore), returning it with its hash. */
  async copyToTemp(relative: string): Promise<ReceivedFile> {
    return this.receive(createReadStream(this.abs(relative)), Number.MAX_SAFE_INTEGER);
  }

  openRead(relative: string, range?: { start: number; end: number }): ReadStream {
    return createReadStream(this.abs(relative), range);
  }

  async exists(relative: string): Promise<boolean> {
    try {
      await fs.access(this.abs(relative));
      return true;
    } catch {
      return false;
    }
  }

  /** Permanent purge only. Missing files are ignored. */
  async deleteBlob(relative: string): Promise<void> {
    await fs.rm(this.abs(relative), { force: true });
    // Remove the document's directory once it is empty.
    await fs.rmdir(path.dirname(this.abs(relative))).catch(() => undefined);
  }

  async discard(tempPath: string | undefined): Promise<void> {
    if (!tempPath) return;
    this.assertTemp(tempPath);
    await fs.rm(tempPath, { force: true });
  }

  private assertTemp(tempPath: string): void {
    const dir = this.abs(STORAGE_DIRS.uploads);
    if (path.dirname(path.resolve(tempPath)) !== dir) {
      throw new AppError(500, 'STORAGE_PATH_VIOLATION', 'Storage path rejected');
    }
  }
}
