/**
 * Phase 6 gate: ONLYOFFICE editing against a simulated Document Server (dev/mockDocumentServer.ts).
 * One save creates exactly one version; duplicate callbacks are idempotent; a broken download
 * leaves no partial version or temp file; read-only mode is enforced; bad JWTs are rejected.
 * The real co-editing check runs against ONLYOFFICE Docs on the deployment server (docs/09).
 */
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DEPARTMENTS, type RoleCode } from '@dmcs/shared';
import { jwtVerify, SignJWT } from 'jose';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startMockDocumentServer, type MockDocumentServer } from '../../dev/mockDocumentServer.js';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { libraryRouter } from '../../src/modules/library/library.routes.js';
import { DisabledScanner } from '../../src/modules/library/scanner.js';
import { StorageService } from '../../src/modules/library/storage.service.js';
import { blankDocx } from '../../src/modules/onlyoffice/blankFiles.js';
import {
  createInternalApp,
  createOnlyofficeService,
  onlyofficeRouter,
} from '../../src/modules/onlyoffice/onlyoffice.routes.js';
import { unzipStored } from '../../src/modules/onlyoffice/zip.js';
import { sharingRouter } from '../../src/modules/sharing/sharing.routes.js';
import { ensureStorageLayout } from '../../src/modules/storage/paths.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

const SECRET = 'onlyoffice-test-secret-'.padEnd(48, 'z');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function binary(res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

const docxText = (bytes: Buffer) =>
  unzipStored(bytes)
    .get('word/document.xml')!
    .toString('utf8')
    .replace(/<[^>]+>/g, ' ');

async function waitFor<T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(!hasTestDb)('ONLYOFFICE editing (simulated Document Server + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let internalServer: Server;
  let internalUrl: string;
  let ds: MockDocumentServer;
  let storageRoot: string;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-onlyoffice-'));
    ds = await startMockDocumentServer({ secret: SECRET });
  });
  afterAll(async () => {
    internalServer?.close();
    await ds?.close();
    await db?.destroy();
    await fs.rm(storageRoot, { recursive: true, force: true });
  });

  function build(enabled = true) {
    ctx = testContext(db);
    ctx.storage = new StorageService(storageRoot);
    ctx.scanner = new DisabledScanner();
    ctx.env = {
      ...ctx.env,
      ONLYOFFICE_ENABLED: enabled,
      ONLYOFFICE_JWT_SECRET: enabled ? SECRET : undefined,
      ONLYOFFICE_INTERNAL_URL: ds.url,
      API_INTERNAL_URL_FOR_ONLYOFFICE: internalUrl ?? 'http://127.0.0.1:1',
    };
    const service = createOnlyofficeService(ctx);
    app = createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [
        authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }),
        libraryRouter(ctx),
        sharingRouter(ctx, { publicPerMinute: 1000 }),
        onlyofficeRouter(ctx, service),
      ],
    });
    return createInternalApp(ctx, service);
  }

  beforeEach(async () => {
    await resetData(db);
    await fs.rm(storageRoot, { recursive: true, force: true });
    await ensureStorageLayout(
      storageRoot,
      DEFAULT_DEPARTMENTS.map((d) => d.code),
    );
    internalServer?.close();
    const internal = build();
    // A real listener: the simulated Document Server fetches files and posts callbacks over HTTP.
    internalServer = await new Promise<Server>((resolve) => {
      const s = internal.listen(0, '127.0.0.1', () => resolve(s));
    });
    internalUrl = `http://127.0.0.1:${(internalServer.address() as AddressInfo).port}`;
    ctx.env.API_INTERNAL_URL_FOR_ONLYOFFICE = internalUrl;
    await createTestUser(db, { roles: [{ code: 'super_admin' }] });
  });

  async function actor(roles: { code: RoleCode }[] = [{ code: 'employee' }], departmentCode = 'FIN') {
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
      upload: (folderUuid: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1/documents/upload?folderUuid=${folderUuid}`)
          .set('Authorization', auth)
          .attach('files', data, { filename: name, contentType: 'application/octet-stream' }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  async function deptRoot(a: Actor): Promise<string> {
    const res = await a.get('/libraries');
    return (res.body as { type: string; root: { uuid: string } }[]).find((l) => l.type === 'department')!.root
      .uuid;
  }
  async function upload(a: Actor, name: string, data: Buffer): Promise<string> {
    const res = await a.upload(await deptRoot(a), name, data);
    expect(res.body.results?.[0]?.status, JSON.stringify(res.body)).toBe('uploaded');
    return res.body.results[0].document.uuid as string;
  }
  const docRow = (uuid: string) =>
    db('documents')
      .where({ uuid })
      .first<{ id: number; edit_key: string | null; version_count: number; current_version_id: number }>(
        'id',
        'edit_key',
        'version_count',
        'current_version_id',
      );
  const versions = async (uuid: string) =>
    db('document_versions as v')
      .join('documents as d', 'd.id', 'v.document_id')
      .where('d.uuid', uuid)
      .orderBy('v.version_number')
      .select<
        { id: number; version_number: number; source: string; modified_by: number; storage_path: string }[]
      >('v.id', 'v.version_number', 'v.source', 'v.modified_by', 'v.storage_path');
  const tempFiles = async () => fs.readdir(path.join(storageRoot, 'Temporary', 'uploads'));
  /** Posts a callback signed like the Document Server does ({token} in the body). */
  const callback = async (docUuid: string, payload: Record<string, unknown>, secret = SECRET) => {
    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode(secret));
    return request(internalServer).post(`/internal/onlyoffice/callback/${docUuid}`).send({ token });
  };
  async function openEditor(a: Actor, uuid: string, mode = 'edit') {
    const res = await a.get(`/documents/${uuid}/editor-config?mode=${mode}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as {
      mode: string;
      readOnlyReason: string | null;
      token: string;
      documentServerUrl: string;
      config: {
        documentType: string;
        document: { key: string; url: string; permissions: Record<string, boolean> };
        editorConfig: { mode: string; callbackUrl?: string; user: { id: string } };
        token: string;
      };
    };
  }

  // -------------------------------------------------------------------------

  describe('editor config', () => {
    it('signs an edit config; everyone on the same version shares one key', async () => {
      const a = await actor();
      const b = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx(['Hello']));
      const cfg = await openEditor(a, uuid);
      expect(cfg.mode).toBe('edit');
      expect(cfg.documentServerUrl).toBe('/office/');
      expect(cfg.config.documentType).toBe('word');
      expect(cfg.config.editorConfig.user.id).toBe(a.uuid);
      const row = await docRow(uuid);
      expect(cfg.config.document.url).toBe(
        `${internalUrl}/internal/onlyoffice/files/${row.current_version_id}`,
      );
      expect(cfg.config.editorConfig.callbackUrl).toBe(`${internalUrl}/internal/onlyoffice/callback/${uuid}`);
      expect(cfg.config.document.key).toMatch(/^[0-9a-f]{20}$/);
      expect(row.edit_key).toBe(cfg.config.document.key);
      // The token is the config itself, signed with the shared secret.
      const { payload } = await jwtVerify(cfg.token, new TextEncoder().encode(SECRET));
      expect(payload.document).toEqual(cfg.config.document);
      expect((await openEditor(b, uuid)).config.document.key).toBe(cfg.config.document.key);
      expect(await db('activity_logs').where({ action: 'document.editor_opened' }).count({ n: '*' })).toEqual(
        [{ n: 2 }],
      );
    });

    it('falls back to read-only without edit permission, when locked, or for view-only formats', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const uuid = await upload(owner, 'memo.docx', blankDocx(['x']));
      const shared = await owner.post('/shares', {
        targetType: 'document',
        targetUuid: uuid,
        recipients: [{ type: 'user', uuid: hr.uuid }],
        canDownload: false,
      });
      expect(shared.status).toBe(201);
      const viewer = await openEditor(hr, uuid);
      expect(viewer).toMatchObject({ mode: 'view', readOnlyReason: 'no_permission' });
      expect(viewer.config.editorConfig.callbackUrl).toBeUndefined();
      // Download, print and copy follow the download permission.
      expect(viewer.config.document.permissions).toMatchObject({
        edit: false,
        download: false,
        print: false,
        copy: false,
      });

      await db('documents').where({ uuid }).update({ is_locked: 1 });
      expect(await openEditor(owner, uuid)).toMatchObject({ mode: 'view', readOnlyReason: 'locked' });

      const pdf = await upload(owner, 'scan.pdf', PDF);
      expect(await openEditor(owner, pdf)).toMatchObject({ mode: 'view', readOnlyReason: 'format' });
      const png = await upload(owner, 'logo.png', PNG);
      expect((await owner.get(`/documents/${png}/editor-config`)).status).toBe(415);
      // Without view access the document doesn't exist.
      const other = await actor([{ code: 'employee' }], 'OPS');
      expect((await other.get(`/documents/${pdf}/editor-config`)).status).toBe(404);
    });

    it('answers 503 while ONLYOFFICE is not configured', async () => {
      build(false);
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx());
      const res = await a.get(`/documents/${uuid}/editor-config`);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('EDITOR_UNAVAILABLE');
      expect((await a.get('/editor/settings')).body).toEqual({ enabled: false });
    });
  });

  describe('internal file endpoint', () => {
    it('streams a version only for a valid Document Server JWT naming that exact version', async () => {
      const a = await actor();
      const bytes = blankDocx(['Original']);
      const uuid = await upload(a, 'plan.docx', bytes);
      const cfg = await openEditor(a, uuid);
      const url = cfg.config.document.url;
      const sign = (payload: object, secret = SECRET) =>
        new SignJWT({ ...payload })
          .setProtectedHeader({ alg: 'HS256' })
          .sign(new TextEncoder().encode(secret));
      const get = (token?: string) => {
        const r = request(internalServer).get(new URL(url).pathname);
        return token ? r.set('AuthorizationJwt', `Bearer ${token}`) : r;
      };
      const ok = await get(await sign({ payload: { url } }))
        .buffer(true)
        .parse(binary as never);
      expect(ok.status).toBe(200);
      expect(Buffer.compare(ok.body as Buffer, bytes)).toBe(0);

      expect((await get()).status).toBe(404);
      expect((await get(await sign({ payload: { url } }, 'wrong-secret'.padEnd(40, 'q')))).status).toBe(404);
      const other = await upload(a, 'other.docx', blankDocx());
      const otherUrl = (await openEditor(a, other)).config.document.url;
      // A token for one version can't fetch another.
      expect((await get(await sign({ payload: { url: otherUrl } }))).status).toBe(404);
    });
  });

  describe('save callback', () => {
    it('rejects callbacks without a valid JWT and creates nothing', async () => {
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx());
      const { config } = await openEditor(a, uuid);
      const payload = {
        key: config.document.key,
        status: 2,
        url: ds.hostFile(blankDocx(['evil'])),
        users: [a.uuid],
      };
      const forged = await callback(uuid, payload, 'not-the-secret'.padEnd(40, 'n'));
      expect(forged.status).toBe(401);
      expect(forged.body).toEqual({ error: 1 });
      const unsigned = await request(internalServer)
        .post(`/internal/onlyoffice/callback/${uuid}`)
        .send(payload);
      expect(unsigned.status).toBe(401);
      expect(await versions(uuid)).toHaveLength(1);
    });

    it('one save creates exactly one version; a repeated callback is idempotent', async () => {
      const a = await actor();
      const b = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx(['Original']));
      const { config } = await openEditor(a, uuid);
      const key = config.document.key;
      const payload = {
        key,
        status: 2,
        url: ds.hostFile(blankDocx(['Original', 'Edited by two people'])),
        changesurl: `${ds.url}/cache/changes.zip`,
        users: [b.uuid],
        history: { changes: [{ user: { id: a.uuid } }, { user: { id: b.uuid } }] },
      };
      const first = await callback(uuid, payload);
      expect(first.body).toEqual({ error: 0 });
      const again = await callback(uuid, payload);
      expect(again.body).toEqual({ error: 0 });

      const list = await versions(uuid);
      expect(list.map((v) => v.source)).toEqual(['upload', 'onlyoffice']);
      expect(list[1]!.modified_by).toBe(b.id);
      const contributors = await db('document_version_contributors')
        .where({ version_id: list[1]!.id })
        .orderBy('user_id')
        .pluck('user_id');
      expect(contributors).toEqual([a.id, b.id].sort((x, y) => x - y));
      const saved = await fs.readFile(path.join(storageRoot, list[1]!.storage_path));
      expect(docxText(saved)).toContain('Edited by two people');

      // Status 2 ends the session: the next opener gets a new key for the new version.
      expect((await docRow(uuid)).edit_key).toBeNull();
      const next = await openEditor(a, uuid);
      expect(next.config.document.key).not.toBe(key);
      expect(await db('onlyoffice_callbacks').where({ doc_key: key }).pluck('outcome')).toEqual(['ok']);
      expect(await db('activity_logs').where({ action: 'document.edited_online' }).count({ n: '*' })).toEqual(
        [{ n: 1 }],
      );
      // Versions API shows the editors as contributors.
      const api = await a.get(`/documents/${uuid}/versions`);
      const v2 = (api.body as { versionNumber: number; contributors: { uuid: string }[] }[]).find(
        (v) => v.versionNumber === 2,
      )!;
      expect(v2.contributors.map((c) => c.uuid).sort()).toEqual([a.uuid, b.uuid].sort());
    });

    it('force-save (status 6) adds a version but keeps the session key', async () => {
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx(['v1']));
      const { config } = await openEditor(a, uuid);
      const key = config.document.key;
      const res = await callback(uuid, {
        key,
        status: 6,
        url: ds.hostFile(blankDocx(['v2'])),
        users: [a.uuid],
      });
      expect(res.body).toEqual({ error: 0 });
      expect((await versions(uuid)).map((v) => v.source)).toEqual(['upload', 'onlyoffice']);
      expect((await docRow(uuid)).edit_key).toBe(key);
      // ... and the final save later still works with the same key.
      await callback(uuid, { key, status: 2, url: ds.hostFile(blankDocx(['v3'])), users: [a.uuid] });
      expect(await versions(uuid)).toHaveLength(3);
      expect((await docRow(uuid)).edit_key).toBeNull();
    });

    it('a broken download leaves no partial version or temp file, and the retry succeeds', async () => {
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx(['v1']));
      const { config } = await openEditor(a, uuid);
      const big = blankDocx(Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} of a long document`));
      const payload = {
        key: config.document.key,
        status: 2,
        url: ds.hostFile(big, { truncateTimes: 1 }),
        users: [a.uuid],
      };
      const failed = await callback(uuid, payload);
      expect(failed.body).toEqual({ error: 1 });
      expect(await versions(uuid)).toHaveLength(1);
      expect(await tempFiles()).toEqual([]);
      expect(await db('onlyoffice_callbacks').pluck('outcome')).toEqual(['failed']);
      expect((await docRow(uuid)).version_count).toBe(1);

      // The Document Server retries the same callback: a failed attempt is not "already done".
      const retry = await callback(uuid, payload);
      expect(retry.body).toEqual({ error: 0 });
      expect(await versions(uuid)).toHaveLength(2);
      expect(await db('onlyoffice_callbacks').pluck('outcome')).toEqual(['ok']);
    });

    it('only downloads from the Document Server, and checks the saved file like an upload', async () => {
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx());
      const { config } = await openEditor(a, uuid);
      const key = config.document.key;
      // SSRF: a URL anywhere else is refused without being fetched.
      const ssrf = await callback(uuid, { key, status: 2, url: `${internalUrl}/internal/onlyoffice/health` });
      expect(ssrf.body).toEqual({ error: 1 });
      // A "docx" that is really a PDF fails the magic-byte check.
      const fake = await callback(uuid, { key, status: 6, url: ds.hostFile(PDF), users: [a.uuid] });
      expect(fake.body).toEqual({ error: 1 });
      const empty = await callback(uuid, {
        key,
        status: 6,
        url: ds.hostFile(Buffer.alloc(0)),
        users: [a.uuid],
      });
      expect(empty.body).toEqual({ error: 1 });
      expect(await versions(uuid)).toHaveLength(1);
      expect(await tempFiles()).toEqual([]);
      const errors = await db('onlyoffice_callbacks').orderBy('id').pluck('error_message');
      expect(errors[0]).toMatch(/not on the document server/);
      expect(errors[1]).toMatch(/FILE_CONTENT_MISMATCH/);
      expect(errors[2]).toMatch(/FILE_EMPTY/);
    });

    it('tracks presence (status 1) and clears it on close (status 4)', async () => {
      const a = await actor();
      const b = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx());
      const { config } = await openEditor(a, uuid);
      const key = config.document.key;
      await callback(uuid, {
        key,
        status: 1,
        users: [a.uuid, b.uuid],
        actions: [{ type: 1, userid: b.uuid }],
      });
      let list = (await a.get(`/documents/${uuid}/collaborators`)).body as { uuid: string }[];
      expect(list.map((c) => c.uuid).sort()).toEqual([a.uuid, b.uuid].sort());
      await callback(uuid, { key, status: 1, users: [b.uuid], actions: [{ type: 0, userid: a.uuid }] });
      list = (await a.get(`/documents/${uuid}/collaborators`)).body as { uuid: string }[];
      expect(list.map((c) => c.uuid)).toEqual([b.uuid]);
      await callback(uuid, { key, status: 4, users: [] });
      expect((await a.get(`/documents/${uuid}/collaborators`)).body).toEqual([]);
      expect(await versions(uuid)).toHaveLength(1);
    });
  });

  describe('end to end with the simulated Document Server', () => {
    it('open → edit → force-save → close produces two versions with the edits', async () => {
      const a = await actor();
      const uuid = await upload(a, 'minutes.docx', blankDocx(['Agenda']));
      const cfg = await openEditor(a, uuid);
      // What api.js does in the browser: hand the signed config to the Document Server.
      const open = await request(ds.url).post('/sim/sessions').send(cfg.config);
      expect(open.status, JSON.stringify(open.body)).toBe(200);
      expect(open.body.paragraphs).toEqual(['Agenda']);
      const collaborators = await waitFor(async () => {
        const r = (await a.get(`/documents/${uuid}/collaborators`)).body as { uuid: string }[];
        return r.length ? r : undefined;
      });
      expect(collaborators[0]!.uuid).toBe(a.uuid);

      expect((await a.post(`/documents/${uuid}/force-save`)).body).toEqual({ saved: false }); // nothing yet
      await request(ds.url)
        .post(`/sim/sessions/${open.body.id}/edit`)
        .send({ userId: a.uuid, text: 'Agenda\nDecisions: ship Phase 6' });
      expect((await a.post(`/documents/${uuid}/force-save`)).body).toEqual({ saved: true });
      await waitFor(async () => (await versions(uuid)).length === 2);
      expect((await docRow(uuid)).edit_key).toBe(cfg.config.document.key);

      await request(ds.url)
        .post(`/sim/sessions/${open.body.id}/edit`)
        .send({ userId: a.uuid, text: 'Agenda\nDecisions: ship Phase 6\nNext: approvals' });
      await request(ds.url).post(`/sim/sessions/${open.body.id}/leave`).send({ userId: a.uuid });
      await waitFor(async () => (await versions(uuid)).length === 3);
      const list = await versions(uuid);
      const last = await fs.readFile(path.join(storageRoot, list[2]!.storage_path));
      expect(docxText(last)).toContain('Next: approvals');
      await waitFor(async () => (await docRow(uuid)).edit_key === null);
      expect((await a.get(`/documents/${uuid}/collaborators`)).body).toEqual([]);
      expect(ds.commands.filter((c) => c.c === 'forcesave')).toHaveLength(2);
    });

    it('force-save needs edit permission and an open session', async () => {
      const a = await actor();
      const uuid = await upload(a, 'plan.docx', blankDocx());
      const noSession = await a.post(`/documents/${uuid}/force-save`);
      expect(noSession.status).toBe(409);
      expect(noSession.body.error.code).toBe('NO_EDITING_SESSION');
      const hr = await actor([{ code: 'employee' }], 'HR');
      await a.post('/shares', {
        targetType: 'document',
        targetUuid: uuid,
        recipients: [{ type: 'user', uuid: hr.uuid }],
      });
      expect((await hr.post(`/documents/${uuid}/force-save`)).status).toBe(403);
    });
  });

  describe('new blank documents', () => {
    it('creates valid docx, xlsx and pptx files that open in the editor', async () => {
      const a = await actor();
      const folderUuid = await deptRoot(a);
      for (const [type, docType] of [
        ['docx', 'word'],
        ['xlsx', 'cell'],
        ['pptx', 'slide'],
      ] as const) {
        const res = await a.post('/documents/new', { folderUuid, name: 'Quarterly plan', type });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        expect(res.body.name).toBe(`Quarterly plan.${type}`);
        const cfg = await openEditor(a, res.body.uuid as string);
        expect(cfg.config.documentType).toBe(docType);
        expect(cfg.mode).toBe('edit');
      }
      // Same name again: renamed, not overwritten.
      const again = await a.post('/documents/new', { folderUuid, name: 'Quarterly plan.docx', type: 'docx' });
      expect(again.body.name).toBe('Quarterly plan (1).docx');
      expect(await db('activity_logs').where({ action: 'document.created' }).count({ n: '*' })).toEqual([
        { n: 4 },
      ]);
    });

    it('needs upload permission in the folder', async () => {
      const a = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const res = await hr.post('/documents/new', { folderUuid: await deptRoot(a), name: 'x', type: 'docx' });
      expect(res.status).toBe(404);
      const bad = await a.post('/documents/new', { folderUuid: await deptRoot(a), name: 'x', type: 'exe' });
      expect(bad.status).toBe(400);
    });
  });
});
