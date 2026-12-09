/**
 * Phase 4 gate: library, storage and the upload pipeline over HTTP against MySQL 8.
 * Path traversal, malicious uploads (EICAR, renamed executables, disallowed types), scanner
 * outages, write-once versions, downloads, the Recycle Bin, search and permissions.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DEPARTMENTS, type RoleCode } from '@dmcs/shared';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { libraryRouter } from '../../src/modules/library/library.routes.js';
import { ClamdScanner } from '../../src/modules/library/scanner.js';
import { StorageService } from '../../src/modules/library/storage.service.js';
import { ensureStorageLayout, STORAGE_DIRS } from '../../src/modules/storage/paths.js';
import { closedPort, EICAR, startFakeClamd } from '../helpers/fakeClamd.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const DOCX = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('[Content_Types].xml word/document.xml'),
]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 1)]);

/** supertest parser that keeps any response body as raw bytes. */
function binary(res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!hasTestDb)('library & storage (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let storageRoot: string;
  let clamd: { port: number; close: () => Promise<void> } | undefined;
  const realClamdPort = process.env.TEST_CLAMAV_PORT ? Number(process.env.TEST_CLAMAV_PORT) : undefined;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-storage-'));
    if (!realClamdPort) clamd = await startFakeClamd();
  });
  afterAll(async () => {
    await clamd?.close();
    await db?.destroy();
    await fs.rm(storageRoot, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await resetData(db);
    await fs.rm(storageRoot, { recursive: true, force: true });
    await ensureStorageLayout(
      storageRoot,
      DEFAULT_DEPARTMENTS.map((d) => d.code),
    );
    ctx = testContext(db);
    ctx.storage = new StorageService(storageRoot);
    ctx.scanner = new ClamdScanner('127.0.0.1', realClamdPort ?? clamd!.port, 20_000);
    app = createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }), libraryRouter(ctx)],
    });
    // The Super Admin who owns the shared library roots.
    await createTestUser(db, { roles: [{ code: 'super_admin' }] });
  });

  async function actor(
    roles: { code: RoleCode; departmentCode?: string }[] = [{ code: 'employee' }],
    departmentCode = 'FIN',
  ) {
    const secret = generateTotpSecret();
    const user = await createTestUser(db, { departmentCode, roles, mfaSecret: secret, mfaKey: ctx.mfaKey });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: user.employeeId, password: DEFAULT_PASSWORD });
    const verify = await request(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpAt(secret, timeStep()) });
    expect(verify.status).toBe(200);
    const auth = `Bearer ${verify.body.accessToken as string}`;
    const uuid = (await db('users').where({ id: user.id }).first<{ uuid: string }>('uuid')).uuid;
    return {
      ...user,
      uuid,
      get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', auth),
      post: (p: string, body?: object) =>
        request(app).post(`/api/v1${p}`).set('Authorization', auth).send(body),
      patch: (p: string, body: object) =>
        request(app).patch(`/api/v1${p}`).set('Authorization', auth).send(body),
      delete: (p: string, body?: object) => {
        const r = request(app).delete(`/api/v1${p}`).set('Authorization', auth);
        return body ? r.send(body) : r;
      },
      upload: (folderUuid: string, files: { name: string; data: Buffer }[], conflict?: string) => {
        let r = request(app)
          .post(`/api/v1/documents/upload?folderUuid=${folderUuid}${conflict ? `&conflict=${conflict}` : ''}`)
          .set('Authorization', auth);
        for (const f of files)
          r = r.attach('files', f.data, { filename: f.name, contentType: 'application/octet-stream' });
        return r;
      },
      uploadVersion: (docUuid: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1/documents/${docUuid}/versions?changeDescription=Updated`)
          .set('Authorization', auth)
          .attach('file', data, { filename: name }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  async function library(a: Actor, type: string, name?: string): Promise<string> {
    const res = await a.get('/libraries');
    expect(res.status).toBe(200);
    const lib = (res.body as { type: string; name: string; root: { uuid: string } }[]).find(
      (l) => l.type === type && (!name || l.name === name),
    );
    expect(lib, `${type} library ${name ?? ''}`).toBeDefined();
    return lib!.root.uuid;
  }

  async function uploadOne(a: Actor, folder: string, name: string, data: Buffer) {
    const res = await a.upload(folder, [{ name, data }]);
    expect(res.status).toBe(200);
    expect(res.body.results[0].status, JSON.stringify(res.body.results[0])).toBe('uploaded');
    return res.body.results[0].document as { uuid: string; name: string; effectivePermissions: string[] };
  }

  async function tempFiles(): Promise<string[]> {
    return fs.readdir(path.join(storageRoot, STORAGE_DIRS.uploads));
  }

  // -------------------------------------------------------------------------

  describe('libraries and folders', () => {
    it('lists the personal, company and own department libraries only', async () => {
      const fin = await actor();
      const res = await fin.get('/libraries');
      const names = (res.body as { type: string; name: string }[]).map((l) => `${l.type}:${l.name}`);
      expect(names).toContain('personal:My files');
      expect(names).toContain('company:Company documents');
      expect(names).toContain('department:Finance');
      expect(names.filter((n) => n.startsWith('department:'))).toHaveLength(1);
      // Calling again creates no duplicate roots.
      await fin.get('/libraries');
      expect(
        Number((await db('folders').whereNull('parent_id').count<{ n: number }[]>({ n: '*' }))[0]!.n),
      ).toBe(2 + DEFAULT_DEPARTMENTS.length);
    });

    it('lists only your own department library; Super Admin sees every department', async () => {
      const departmentLibraries = async (a: Awaited<ReturnType<typeof actor>>) =>
        ((await a.get('/libraries')).body as { type: string; name: string }[])
          .filter((l) => l.type === 'department')
          .map((l) => l.name);
      // Kojo in Safety sees only Safety (plus his own files and the company library).
      const kojo = await actor([{ code: 'employee' }], 'SAF');
      const kojoLibs = ((await kojo.get('/libraries')).body as { type: string; name: string }[]).map(
        (l) => `${l.type}:${l.name}`,
      );
      expect(kojoLibs).toEqual(['personal:My files', 'company:Company documents', 'department:Safety']);
      // A Company Admin is limited to their own department's documents too.
      expect(await departmentLibraries(await actor([{ code: 'company_admin' }], 'ADM'))).toEqual([
        'Administration',
      ]);
      expect(await departmentLibraries(await actor([{ code: 'super_admin' }], 'ADM'))).toHaveLength(
        DEFAULT_DEPARTMENTS.length,
      );
      // Opening another department's library directly is refused as "not found".
      const finRoot = await library(await actor(), 'department');
      expect((await kojo.get(`/folders/${finRoot}`)).status).toBe(404);
    });

    it('creates, renames and rejects bad or duplicate folder names', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      const created = await a.post('/folders', { parentUuid: root, name: 'Budgets' });
      expect(created.status).toBe(201);
      expect(created.body.effectivePermissions).toContain('document.upload');
      expect((await a.post('/folders', { parentUuid: root, name: 'budgets' })).body.error.code).toBe(
        'NAME_CONFLICT',
      );
      for (const bad of ['a/b', '..', 'x<y', 'trailing.']) {
        expect((await a.post('/folders', { parentUuid: root, name: bad })).status, bad).toBe(400);
      }
      const renamed = await a.patch(`/folders/${created.body.uuid}`, { name: 'Budgets 2026' });
      expect(renamed.body.name).toBe('Budgets 2026');
      expect((await a.patch(`/folders/${root}`, { name: 'Mine' })).status).toBe(403);
      expect((await a.delete(`/folders/${root}`)).status).toBe(403);

      const detail = await a.get(`/folders/${created.body.uuid}`);
      expect(detail.body.breadcrumb).toEqual([{ uuid: root, name: 'Finance' }]);
    });

    it('hides other departments’ folders (404, not 403)', async () => {
      const fin = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const root = await library(fin, 'department');
      const folder = (await fin.post('/folders', { parentUuid: root, name: 'Payroll' })).body.uuid as string;
      expect((await hr.get(`/folders/${folder}`)).status).toBe(404);
      expect((await hr.post('/folders', { parentUuid: folder, name: 'x' })).status).toBe(404);
    });

    it('moves a folder with its subtree and refuses to move it into itself', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const parent = (await a.post('/folders', { parentUuid: root, name: 'A' })).body.uuid as string;
      const child = (await a.post('/folders', { parentUuid: parent, name: 'B' })).body.uuid as string;
      const other = (await a.post('/folders', { parentUuid: root, name: 'C' })).body.uuid as string;
      const doc = await uploadOne(a, child, 'deep.pdf', PDF);

      expect((await a.post(`/folders/${parent}/move`, { targetFolderUuid: child })).body.error.code).toBe(
        'MOVE_INTO_SELF',
      );
      expect((await a.post(`/folders/${parent}/move`, { targetFolderUuid: other })).status).toBe(200);
      const rows = await db('folders')
        .whereIn('uuid', [parent, child, other])
        .select('uuid', 'path', 'depth', 'parent_id', 'id');
      const byUuid = Object.fromEntries(rows.map((r) => [r.uuid, r]));
      expect(byUuid[parent].path).toBe(`${byUuid[other].path}${byUuid[parent].id}/`);
      expect(byUuid[child].path).toBe(`${byUuid[parent].path}${byUuid[child].id}/`);
      expect(byUuid[child].depth).toBe(3);
      expect((await a.get(`/documents/${doc.uuid}`)).status).toBe(200);
    });

    it('copies a folder tree with fresh blobs owned by the copier', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const src = (await a.post('/folders', { parentUuid: root, name: 'Src' })).body.uuid as string;
      const sub = (await a.post('/folders', { parentUuid: src, name: 'Sub' })).body.uuid as string;
      await uploadOne(a, sub, 'one.pdf', PDF);
      const copy = await a.post(`/folders/${src}/copy`, { targetFolderUuid: root });
      expect(copy.status).toBe(201);
      expect(copy.body.name).toBe('Src (1)');
      const children = await a.get(`/folders/${copy.body.uuid}/children`);
      expect(children.body.folders.map((f: { name: string }) => f.name)).toEqual(['Sub']);
      const inner = await a.get(`/folders/${children.body.folders[0].uuid}/children`);
      expect(inner.body.documents).toHaveLength(1);
      const paths = await db('document_versions').pluck('storage_path');
      expect(new Set(paths).size).toBe(2);
      expect(
        await db('document_versions').where({ source: 'copy' }).count<{ n: number }[]>({ n: '*' }),
      ).toEqual([{ n: 1 }]);
    });
  });

  // -------------------------------------------------------------------------

  describe('upload pipeline', () => {
    it('stores a file write-once under the document UUID with its hash', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      const doc = await uploadOne(a, root, 'Budget.pdf', PDF);
      const version = await db('document_versions as v')
        .join('documents as d', 'd.id', 'v.document_id')
        .where('d.uuid', doc.uuid)
        .first('v.storage_path', 'v.sha256', 'v.size_bytes', 'v.scan_status', 'd.storage_area');
      expect(version.storage_area).toBe('FIN');
      expect(version.storage_path).toMatch(
        new RegExp(`^Documents/FIN/${doc.uuid}/v0001-[0-9a-f]{12}\\.pdf$`),
      );
      expect(version.sha256).toBe(sha256(PDF));
      expect(version.scan_status).toBe('clean');
      expect(await fs.readFile(path.join(storageRoot, version.storage_path))).toEqual(PDF);
      expect(await tempFiles()).toEqual([]);
      const audit = await db('activity_logs').where({ action: 'document.uploaded' }).first();
      expect(audit).toBeDefined();
    });

    it('never lets a filename choose the storage path (path traversal)', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      for (const evil of [
        '../../../../Windows/evil.pdf',
        '..\\..\\boot.pdf',
        'C:\\temp\\x.pdf',
        '/etc/passwd.pdf',
      ]) {
        const res = await a.upload(root, [{ name: evil, data: PDF }]);
        const result = res.body.results[0];
        expect(result.status, evil).toBe('uploaded');
        expect(result.document.name).not.toMatch(/[\\/]|\.\./);
      }
      const paths = (await db('document_versions').pluck('storage_path')) as string[];
      for (const p of paths) {
        expect(p).toMatch(/^Documents\/FIN\/[0-9a-f-]{36}\/v0001-[0-9a-f]{12}\.pdf$/);
        expect(path.resolve(storageRoot, p).startsWith(path.resolve(storageRoot) + path.sep)).toBe(true);
      }
    });

    it('rejects the EICAR test file, records it and keeps nothing', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      const res = await a.upload(root, [
        { name: 'eicar.txt', data: Buffer.from(EICAR) },
        { name: 'fine.txt', data: Buffer.from('quarterly notes\n') },
      ]);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'MALWARE_DETECTED' });
      expect(res.body.results[1].status).toBe('uploaded'); // partial success
      expect(await db('documents').count<{ n: number }[]>({ n: '*' })).toEqual([{ n: 1 }]);
      const audit = await db('activity_logs').where({ action: 'upload.malware_detected' }).first();
      const details = typeof audit.details === 'string' ? JSON.parse(audit.details) : audit.details;
      expect(details.signature).toMatch(/eicar/i);
      expect(await tempFiles()).toEqual([]);
    });

    it('rejects disallowed types, renamed executables, empty and oversized files', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      await db('system_settings')
        .insert({ setting_key: 'max_upload_bytes', value: JSON.stringify(1024) })
        .onConflict('setting_key')
        .merge();
      ctx.settings.invalidate();
      const res = await a.upload(root, [
        { name: 'setup.exe', data: EXE },
        { name: 'page.html', data: Buffer.from('<html><script>alert(1)</script></html>') },
        { name: 'invoice.pdf', data: EXE },
        { name: 'notes.txt', data: Buffer.from('<!DOCTYPE html><script>alert(1)</script>') },
        { name: 'photo.png', data: PDF },
        { name: 'empty.pdf', data: Buffer.alloc(0) },
        { name: 'big.pdf', data: Buffer.concat([PDF, Buffer.alloc(2048, 32)]) },
        { name: 'noextension', data: PDF },
      ]);
      expect(res.body.results.map((r: { code: string }) => r.code)).toEqual([
        'FILE_TYPE_NOT_ALLOWED',
        'FILE_TYPE_NOT_ALLOWED',
        'FILE_CONTENT_MISMATCH',
        'FILE_CONTENT_MISMATCH',
        'FILE_CONTENT_MISMATCH',
        'FILE_EMPTY',
        'FILE_TOO_LARGE',
        'FILE_TYPE_NOT_ALLOWED',
      ]);
      expect(await db('documents').count<{ n: number }[]>({ n: '*' })).toEqual([{ n: 0 }]);
      expect(await tempFiles()).toEqual([]);
    });

    it('fails closed when the malware scanner is unavailable', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      ctx.scanner = new ClamdScanner('127.0.0.1', await closedPort(), 2000);
      const res = await a.upload(root, [{ name: 'ok.pdf', data: PDF }]);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'SCANNER_UNAVAILABLE' });
      expect(await db('documents').count<{ n: number }[]>({ n: '*' })).toEqual([{ n: 0 }]);
      expect(await tempFiles()).toEqual([]);
    });

    it('handles name conflicts by renaming, versioning or failing', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      await uploadOne(a, root, 'Plan.docx', DOCX);
      const renamed = await a.upload(root, [{ name: 'plan.docx', data: DOCX }]);
      expect(renamed.body.results[0].document.name).toBe('plan (1).docx');
      const versioned = await a.upload(root, [{ name: 'Plan.docx', data: DOCX }], 'version');
      expect(versioned.body.results[0].status).toBe('versioned');
      expect(versioned.body.results[0].document.versionCount).toBe(2);
      const failed = await a.upload(root, [{ name: 'Plan.docx', data: DOCX }], 'fail');
      expect(failed.body.results[0].code).toBe('NAME_CONFLICT');
    });

    it('needs upload permission on the folder', async () => {
      const viewer = await actor([{ code: 'viewer' }]);
      const owner = await actor();
      const root = await library(owner, 'department');
      const res = await viewer.upload(root, [{ name: 'x.pdf', data: PDF }]);
      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------

  describe('downloads and previews', () => {
    it('streams the file with a safe Content-Disposition and checks permission', async () => {
      const a = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const root = await library(a, 'department');
      const doc = await uploadOne(a, root, 'Résumé "final".pdf', PDF);
      const res = await a
        .get(`/documents/${doc.uuid}/download`)
        .buffer(true)
        .parse(binary as never);
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="R_sum_ _final_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20_final_.pdf`,
      );
      expect(Buffer.from(res.body)).toEqual(PDF);
      expect((await hr.get(`/documents/${doc.uuid}/download`)).status).toBe(404);
      expect(await db('activity_logs').where({ action: 'document.downloaded' }).first()).toBeDefined();
    });

    it('previews images and text inside a CSP sandbox, not office files', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const png = await uploadOne(a, root, 'p.png', PNG);
      const res = await a.get(`/documents/${png.uuid}/preview`);
      expect(res.headers['content-disposition']).toMatch(/^inline;/);
      expect(res.headers['content-security-policy']).toMatch(/^sandbox;/);
      // PDFs can't be sandboxed (the viewer would refuse to load) but must not run script.
      const pdf = await uploadOne(a, root, 'p.pdf', PDF);
      const pdfRes = await a
        .get(`/documents/${pdf.uuid}/preview`)
        .buffer(true)
        .parse(binary as never);
      expect(pdfRes.headers['content-security-policy']).toBe(
        "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
      );
      const docx = await uploadOne(a, root, 'd.docx', DOCX);
      expect((await a.get(`/documents/${docx.uuid}/preview`)).body.error.code).toBe('PREVIEW_UNAVAILABLE');
    });

    it('issues single-use download links and re-checks permission on use', async () => {
      const a = await actor();
      const root = await library(a, 'department');
      const doc = await uploadOne(a, root, 'linked.pdf', PDF);
      const link = await a.get(`/documents/${doc.uuid}/download-link`);
      expect(link.status).toBe(200);
      expect((await request(app).get(link.body.url)).status).toBe(200);
      expect((await request(app).get(link.body.url)).status).toBe(404);
      expect((await request(app).get('/api/v1/files/not-a-real-token-at-all')).status).toBe(404);

      const again = await a.get(`/documents/${doc.uuid}/download-link`);
      await db('users').where({ id: a.id }).update({ status: 'deactivated' });
      expect((await request(app).get(again.body.url)).status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------

  describe('versions', () => {
    it('adds versions, restores an old one as a new version and never deletes', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const doc = await uploadOne(a, root, 'Policy.docx', DOCX);
      const v2 = Buffer.concat([DOCX, Buffer.from(' v2')]);
      expect((await a.uploadVersion(doc.uuid, 'Policy.docx', v2)).status).toBe(201);
      expect((await a.uploadVersion(doc.uuid, 'Policy.pdf', PDF)).body.error.code).toBe(
        'VERSION_TYPE_MISMATCH',
      );
      const versions = await a.get(`/documents/${doc.uuid}/versions`);
      expect(versions.body.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2, 1]);
      const v1 = versions.body[1];
      const restored = await a.post(`/documents/${doc.uuid}/versions/${v1.id}/restore`, {});
      expect(restored.status).toBe(201);
      expect(restored.body.currentVersion).toBe(3);
      const all = await db('document_versions')
        .orderBy('version_number')
        .select('source', 'sha256', 'storage_path');
      expect(all.map((v) => v.source)).toEqual(['upload', 'upload', 'restore']);
      expect(all[2].sha256).toBe(all[0].sha256);
      expect(new Set(all.map((v) => v.storage_path)).size).toBe(3);
      const old = await a
        .get(`/documents/${doc.uuid}/download?versionId=${v1.id}`)
        .buffer(true)
        .parse(binary as never);
      expect(Buffer.from(old.body)).toEqual(DOCX);
    });

    it('refuses new versions and edits of a locked document', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const doc = await uploadOne(a, root, 'Locked.docx', DOCX);
      await db('documents').where({ uuid: doc.uuid }).update({ is_locked: 1 });
      expect((await a.uploadVersion(doc.uuid, 'Locked.docx', DOCX)).status).toBe(423);
      expect((await a.patch(`/documents/${doc.uuid}`, { name: 'Other.docx' })).status).toBe(423);
      expect((await a.delete(`/documents/${doc.uuid}`)).status).toBe(423);
    });
  });

  // -------------------------------------------------------------------------

  describe('metadata, move and copy', () => {
    it('renames (keeping the extension), tags and categorises', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const doc = await uploadOne(a, root, 'a.pdf', PDF);
      expect((await a.patch(`/documents/${doc.uuid}`, { name: 'a.exe' })).body.error.code).toBe(
        'EXTENSION_CHANGE',
      );
      const category = await db('categories').first('id');
      const res = await a.patch(`/documents/${doc.uuid}`, {
        name: 'Annual report.pdf',
        tags: ['finance', 'Q4', 'finance'],
        categoryId: category?.id ?? null,
        description: 'For the board',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        name: 'Annual report.pdf',
        tags: ['finance', 'Q4'],
        description: 'For the board',
      });
      expect((await a.get('/tags?q=fin')).body).toEqual(['finance']);
    });

    it('moves a document between libraries and copies it with a fresh blob', async () => {
      const a = await actor();
      const personal = await library(a, 'personal');
      const dept = await library(a, 'department');
      const doc = await uploadOne(a, personal, 'm.pdf', PDF);
      const moved = await a.post(`/documents/${doc.uuid}/move`, { targetFolderUuid: dept });
      expect(moved.body).toMatchObject({ library: 'department', department: { code: 'FIN' } });
      const copy = await a.post(`/documents/${doc.uuid}/copy`, { targetFolderUuid: dept });
      expect(copy.status).toBe(201);
      expect(copy.body.name).toBe('m (1).pdf');
    });
  });

  // -------------------------------------------------------------------------

  describe('Recycle Bin', () => {
    it('deletes softly, lists for the owner only, restores and purges (admins only)', async () => {
      const a = await actor();
      const other = await actor();
      const admin = await actor([{ code: 'super_admin' }]);
      const root = await library(a, 'department');
      const doc = await uploadOne(a, root, 'Trash me.pdf', PDF);
      expect((await a.delete(`/documents/${doc.uuid}`)).status).toBe(204);
      expect((await a.get(`/documents/${doc.uuid}`)).status).toBe(404);
      const bin = await a.get('/recycle-bin');
      expect(bin.body).toHaveLength(1);
      expect(bin.body[0]).toMatchObject({ kind: 'document', originalLocation: 'Finance' });
      expect((await other.get('/recycle-bin')).body).toHaveLength(0);

      expect((await a.post(`/recycle-bin/document/${doc.uuid}/restore`)).status).toBe(204);
      expect((await a.get(`/documents/${doc.uuid}`)).status).toBe(200);

      await a.delete(`/documents/${doc.uuid}`);
      expect((await a.delete(`/recycle-bin/document/${doc.uuid}`)).status).toBe(403);
      const blob = (await db('document_versions').first('storage_path')).storage_path as string;
      expect((await admin.delete(`/recycle-bin/document/${doc.uuid}`)).status).toBe(204);
      expect(await db('documents').count<{ n: number }[]>({ n: '*' })).toEqual([{ n: 0 }]);
      await expect(fs.access(path.join(storageRoot, blob))).rejects.toThrow();
    });

    it('restores into the library root when the original folder is gone, renaming on conflict', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const folder = (await a.post('/folders', { parentUuid: root, name: 'Temp' })).body.uuid as string;
      const doc = await uploadOne(a, folder, 'x.pdf', PDF);
      await a.delete(`/documents/${doc.uuid}`);
      await a.delete(`/folders/${folder}`);
      await uploadOne(a, root, 'x.pdf', PDF);
      expect((await a.post(`/recycle-bin/document/${doc.uuid}/restore`)).status).toBe(204);
      const restored = await a.get(`/documents/${doc.uuid}`);
      expect(restored.body).toMatchObject({ folderUuid: root, name: 'x (1).pdf' });
    });

    it('a deleted folder hides its contents everywhere', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const folder = (await a.post('/folders', { parentUuid: root, name: 'Gone' })).body.uuid as string;
      const doc = await uploadOne(a, folder, 'inside.pdf', PDF);
      await a.delete(`/folders/${folder}`);
      expect((await a.get(`/documents/${doc.uuid}`)).status).toBe(404);
      expect((await a.get('/search?q=inside')).body.documents).toHaveLength(0);
      expect((await a.get('/recycle-bin')).body.map((i: { kind: string }) => i.kind)).toEqual(['folder']);
    });
  });

  // -------------------------------------------------------------------------

  describe('search, favourites and recent', () => {
    it('finds only what the user may see', async () => {
      const fin = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const finRoot = await library(fin, 'department');
      const hrRoot = await library(hr, 'department');
      await uploadOne(fin, finRoot, 'Salary bands.pdf', PDF);
      await uploadOne(hr, hrRoot, 'Salary review.pdf', PDF);
      const finRes = await fin.get('/search?q=salary');
      expect(finRes.body.documents.map((d: { name: string }) => d.name)).toEqual(['Salary bands.pdf']);
      expect(finRes.body.total).toBe(1);
      const percent = await fin.get('/search?q=%25');
      expect(percent.body.documents).toHaveLength(0);
      expect((await fin.get('/search?q=sal&type=docx')).body.documents).toHaveLength(0);
    });

    it('keeps favourites and recently opened documents per user', async () => {
      const a = await actor();
      const root = await library(a, 'personal');
      const doc = await uploadOne(a, root, 'fav.pdf', PDF);
      expect((await a.post(`/favourites/document/${doc.uuid}`)).status).toBe(204);
      expect((await a.post(`/favourites/document/${doc.uuid}`)).status).toBe(204);
      const favs = await a.get('/views/favourites');
      expect(
        favs.body.documents.map((d: { name: string; isFavourite: boolean }) => [d.name, d.isFavourite]),
      ).toEqual([['fav.pdf', true]]);
      await a.get(`/documents/${doc.uuid}`);
      expect((await a.get('/views/recent')).body.map((d: { name: string }) => d.name)).toEqual(['fav.pdf']);
      expect((await a.get('/views/my-documents')).body).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------

  describe('transfer ownership', () => {
    it('moves a leaver’s personal library to another user (Super Admin only)', async () => {
      const leaver = await actor();
      const heir = await actor();
      const admin = await actor([{ code: 'super_admin' }]);
      const root = await library(leaver, 'personal');
      const sub = (await leaver.post('/folders', { parentUuid: root, name: 'Projects' })).body.uuid as string;
      await uploadOne(leaver, root, 'loose.pdf', PDF);
      await uploadOne(leaver, sub, 'deep.pdf', PDF);

      expect(
        (await heir.post(`/users/${leaver.uuid}/transfer-ownership`, { toUserUuid: heir.uuid })).status,
      ).toBe(403);
      const res = await admin.post(`/users/${leaver.uuid}/transfer-ownership`, { toUserUuid: heir.uuid });
      expect(res.body).toEqual({ folders: 1, documents: 2 });
      const heirRoot = await library(heir, 'personal');
      const holder = (await heir.get(`/folders/${heirRoot}/children`)).body.folders[0];
      expect(holder.name).toMatch(/^From Test User/);
      const inside = await heir.get(`/folders/${holder.uuid}/children`);
      expect(inside.body.folders.map((f: { name: string }) => f.name)).toEqual(['Projects']);
      expect(inside.body.documents.map((d: { name: string }) => d.name)).toEqual(['loose.pdf']);
      expect((await leaver.get('/views/my-documents')).body).toHaveLength(0);
    });
  });

  describe('delete a user', () => {
    it('Super Admin deletes a deactivated account; everything they own goes to the chosen person', async () => {
      const leaver = await actor();
      const heir = await actor();
      const colleague = await actor();
      const admin = await actor([{ code: 'super_admin' }]);
      const companyAdmin = await actor([{ code: 'company_admin' }]);
      const personal = await library(leaver, 'personal');
      const dept = await library(leaver, 'department');
      await uploadOne(leaver, personal, 'mine.pdf', PDF);
      const shared = (await uploadOne(leaver, dept, 'team.pdf', PDF)).uuid;
      const binned = (await uploadOne(leaver, dept, 'old.pdf', PDF)).uuid;
      expect((await leaver.delete(`/documents/${binned}`)).status).toBeLessThan(300);
      // Something shared with the leaver, and something the leaver shared.
      const theirs = (await uploadOne(colleague, await library(colleague, 'personal'), 'c.pdf', PDF)).uuid;
      const docId = async (u: string) =>
        (await db('documents').where({ uuid: u }).first<{ id: number }>('id')).id;
      await db('document_shares').insert([
        { document_id: await docId(theirs), target_user_id: leaver.id, shared_by: colleague.id, can_view: 1 },
        { document_id: await docId(shared), target_user_id: colleague.id, shared_by: leaver.id, can_view: 1 },
      ]);
      const body = { transferToUuid: heir.uuid };

      // Only Super Admin; never yourself; deactivate first; receiver must be someone else.
      expect((await companyAdmin.delete(`/users/${leaver.uuid}`, body)).status).toBe(403);
      expect((await admin.delete(`/users/${admin.uuid}`, body)).body.error.code).toBe('CANNOT_DELETE_SELF');
      expect((await admin.delete(`/users/${leaver.uuid}`, body)).body.error.code).toBe('USER_ACTIVE');
      await db('users').where({ id: leaver.id }).update({ status: 'deactivated' });
      expect(
        (await admin.delete(`/users/${leaver.uuid}`, { transferToUuid: leaver.uuid })).body.error.code,
      ).toBe('SAME_USER');
      expect((await admin.delete(`/users/${leaver.uuid}`)).status).toBe(400);

      // A workflow that names them blocks the delete until it is changed.
      const [wf] = await db('approval_workflows').insert({ name: 'Named approver' });
      await db('approval_workflow_steps').insert({
        workflow_id: wf,
        step_order: 1,
        name: 'Leaver',
        approver_type: 'user',
        approver_user_id: leaver.id,
      });
      expect((await admin.delete(`/users/${leaver.uuid}`, body)).body.error.code).toBe('HAS_APPROVAL_WORK');
      await db('approval_workflows').where({ id: wf }).delete();

      const res = await admin.delete(`/users/${leaver.uuid}`, body);
      expect(res.status).toBe(204);
      expect(await db('users').where({ id: leaver.id }).first()).toBeUndefined();
      const owners = await db('documents').whereIn('uuid', [shared, binned]).pluck('owner_id');
      expect(owners).toEqual([heir.id, heir.id]);
      expect(
        await db('folders')
          .where({ root_key: `personal:${leaver.id}` })
          .first(),
      ).toBeUndefined();
      const heirRoot = await library(heir, 'personal');
      const holder = (await heir.get(`/folders/${heirRoot}/children`)).body.folders[0];
      expect(holder.name).toMatch(/^From /);
      expect(
        (await heir.get(`/folders/${holder.uuid}/children`)).body.documents.map(
          (d: { name: string }) => d.name,
        ),
      ).toEqual(['mine.pdf']);
      // Shares to them are gone; their own share stays, with no sharer.
      expect(await db('document_shares').where({ target_user_id: leaver.id })).toHaveLength(0);
      const teamDoc = (await db('documents').where({ uuid: shared }).first<{ id: number }>('id')).id;
      const kept = await db('document_shares').where({ document_id: teamDoc, target_user_id: colleague.id });
      expect(kept).toHaveLength(1);
      expect(kept[0].shared_by).toBeNull();
      expect(
        (
          await db('activity_logs')
            .where({ action: 'user.deleted' })
            .first<{ entity_label: string }>('entity_label')
        ).entity_label,
      ).toContain(leaver.employeeId);
    });
  });
});
