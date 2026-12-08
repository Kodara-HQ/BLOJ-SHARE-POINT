import { createReadStream } from 'node:fs';
import net from 'node:net';

export type ScanResult = { clean: true } | { clean: false; signature: string };

export interface VirusScanner {
  /** Scans a file. Throws ScannerUnavailableError when no verdict could be obtained (fail closed). */
  scanFile(filePath: string): Promise<ScanResult>;
  ping(): Promise<void>;
  /** 'clean' when a real scan ran, 'skipped' when scanning is disabled (development only). */
  readonly mode: 'clean' | 'skipped';
}

export class ScannerUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ScannerUnavailableError';
  }
}

const CHUNK = 64 * 1024;

/** clamd client speaking the INSTREAM protocol over TCP (docs/01 "scanning"). */
export class ClamdScanner implements VirusScanner {
  readonly mode = 'clean' as const;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  private session(write: (socket: net.Socket) => Promise<void>): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new ScannerUnavailableError('Malware scanner unavailable', { cause: err }));
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error('clamd timed out')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim());
      });
      socket.on('connect', () => {
        write(socket).catch(fail);
      });
    });
  }

  async ping(): Promise<void> {
    const reply = await this.session(async (s) => {
      s.write('zPING\0');
    });
    if (reply !== 'PONG') throw new ScannerUnavailableError(`Unexpected clamd reply: ${reply}`);
  }

  async scanFile(filePath: string): Promise<ScanResult> {
    const reply = await this.session(async (socket) => {
      socket.write('zINSTREAM\0');
      for await (const data of createReadStream(filePath, { highWaterMark: CHUNK })) {
        const buf = data as Buffer;
        const len = Buffer.alloc(4);
        len.writeUInt32BE(buf.length);
        if (!socket.write(Buffer.concat([len, buf]))) {
          await new Promise<void>((r) => socket.once('drain', () => r()));
        }
      }
      socket.write(Buffer.alloc(4));
    });
    // "stream: OK" | "stream: <Signature> FOUND" | "INSTREAM size limit exceeded. ERROR" | "… ERROR"
    if (/^stream: OK$/.test(reply)) return { clean: true };
    const found = /^stream: (.+) FOUND$/.exec(reply);
    if (found) return { clean: false, signature: found[1]! };
    throw new ScannerUnavailableError(`clamd could not scan the file: ${reply}`);
  }
}

/** Development-only scanner (CLAMAV_ENABLED=false). Versions are recorded with scan_status 'skipped'. */
export class DisabledScanner implements VirusScanner {
  readonly mode = 'skipped' as const;
  async ping(): Promise<void> {}
  async scanFile(): Promise<ScanResult> {
    return { clean: true };
  }
}
