/**
 * Phase 5 gate: sharing and explicit permissions over HTTP against MySQL 8.
 * Expired and revoked shares deny access; breaking inheritance works (with and without copying);
 * nobody can hand out more than they hold; external links stay off unless enabled.
 */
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
import { sharingRouter } from '../../src/modules/sharing/sharing.routes.js';
import { ensureStorageLayout } from '../../src/modules/storage/paths.js';
import { startFakeClamd } from '../helpers/fakeClamd.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

function binary(res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

describe.skipIf(!hasTestDb)('sharing & ACL (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let storageRoot: string;
  let clamd: { port: number; close: () => Promise<void> } | undefined;
  const realClamdPort = process.env.TEST_CLAMAV_PORT ? Number(process.env.TEST_CLAMAV_PORT) : undefined;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-sharing-'));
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
      routers: [
        authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }),
        libraryRouter(ctx),
        sharingRouter(ctx, { publicPerMinute: 1000 }),
      ],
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
      put: (p: string, body: object) => request(app).put(`/api/v1${p}`).set('Authorization', auth).send(body),
      patch: (p: string, body: object) =>
        request(app).patch(`/api/v1${p}`).set('Authorization', auth).send(body),
      delete: (p: string) => request(app).delete(`/api/v1${p}`).set('Authorization', auth),
      upload: (folderUuid: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1/documents/upload?folderUuid=${folderUuid}`)
          .set('Authorization', auth)
          .attach('files', data, { filename: name, contentType: 'application/octet-stream' }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  async function library(a: Actor, type: string): Promise<string> {
    const res = await a.get('/libraries');
    const lib = (res.body as { type: string; root: { uuid: string } }[]).find((l) => l.type === type);
    expect(lib).toBeDefined();
    return lib!.root.uuid;
  }
  async function folder(a: Actor, parentUuid: string, name: string): Promise<string> {
    const res = await a.post('/folders', { parentUuid, name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.uuid as string;
  }
  async function upload(a: Actor, folderUuid: string, name = 'report.pdf'): Promise<string> {
    const res = await a.upload(folderUuid, name, PDF);
    expect(res.body.results?.[0]?.status, JSON.stringify(res.body)).toBe('uploaded');
    return res.body.results[0].document.uuid as string;
  }
  const share = (a: Actor, targetUuid: string, to: Actor, extra: object = {}, targetType = 'document') =>
    a.post('/shares', { targetType, targetUuid, recipients: [{ type: 'user', uuid: to.uuid }], ...extra });

  // -------------------------------------------------------------------------

  describe('shares', () => {
    it('grants access to a user who had none, listed under Shared with me / Shared by me', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'department'));
      expect((await hr.get(`/documents/${doc}`)).status).toBe(404);

      const res = await share(owner, doc, hr, { canDownload: false, message: 'For review' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data[0]).toMatchObject({
        recipient: { type: 'user', key: hr.uuid },
        canEdit: false,
        canDownload: false,
        status: 'active',
        message: 'For review',
        canModify: true,
      });

      const seen = await hr.get(`/documents/${doc}`);
      expect(seen.status).toBe(200);
      expect(seen.body.effectivePermissions).toEqual(['document.view']);
      expect((await hr.get(`/documents/${doc}/download`)).status).toBe(403);
      expect((await hr.get(`/documents/${doc}/preview`)).status).toBe(200);

      const withMe = await hr.get('/views/shared-with-me');
      expect(withMe.body.documents.map((d: { uuid: string }) => d.uuid)).toEqual([doc]);
      expect(withMe.body.documents[0].share.sharedBy.uuid).toBe(owner.uuid);
      const byMe = await owner.get('/views/shared-by-me');
      expect(byMe.body.data).toHaveLength(1);
      expect(byMe.body.data[0].item.uuid).toBe(doc);
      expect(await db('activity_logs').where({ action: 'share.created' }).first()).toBeDefined();
    });

    it('revoked shares deny access immediately', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'department'));
      const id = (await share(owner, doc, hr)).body.data[0].id as number;
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);

      expect((await owner.delete(`/shares/${id}`)).status).toBe(204);
      expect((await hr.get(`/documents/${doc}`)).status).toBe(404);
      expect((await hr.get('/views/shared-with-me')).body.documents).toEqual([]);
      expect((await owner.get('/views/shared-by-me')).body.data).toEqual([]);
      expect((await owner.delete(`/shares/${id}`)).status).toBe(404);
    });

    it('expired shares deny access, and expiry must be in the future', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'department'));
      const past = await share(owner, doc, hr, { expiresAt: new Date(Date.now() - 60_000).toISOString() });
      expect(past.body.error.code).toBe('EXPIRY_IN_PAST');
      const tooFar = await share(owner, doc, hr, { expiresAt: new Date(Date.now() + 400 * 86_400_000) });
      expect(tooFar.body.error.code).toBe('EXPIRY_TOO_FAR');

      const ok = await share(owner, doc, hr, { expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
      expect(ok.status).toBe(201);
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);

      // Time passes.
      await db('document_shares').update({ expires_at: new Date(Date.now() - 1000) });
      expect((await hr.get(`/documents/${doc}`)).status).toBe(404);
      expect((await hr.get('/views/shared-with-me')).body.documents).toEqual([]);
      expect((await owner.get(`/documents/${doc}/shares`)).body.data[0].status).toBe('expired');
    });

    it('a folder share reaches its contents, even below an inheritance break', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const hr = await actor([{ code: 'employee' }], 'HR');
      const top = await folder(head, await library(head, 'department'), 'Board');
      const inner = await folder(head, top, 'Minutes');
      const doc = await upload(head, inner);
      expect((await share(head, top, hr, {}, 'folder')).status).toBe(201);
      expect((await head.put(`/folders/${inner}/inheritance`, { inherit: false })).status).toBe(200);

      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);
      expect((await hr.get(`/folders/${inner}/children`)).body.documents).toHaveLength(1);
      const listed = (await head.get(`/documents/${doc}/shares`)).body.data;
      expect(listed[0]).toMatchObject({ inherited: true, via: { uuid: top }, canModify: false });
    });

    it('sharing again updates the earlier share instead of stacking another', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'department'));
      await share(owner, doc, hr);
      const again = await share(owner, doc, hr, { canEdit: true });
      expect(again.body.data).toHaveLength(1);
      expect(again.body.data[0].canEdit).toBe(true);
      expect((await hr.get(`/documents/${doc}`)).body.effectivePermissions).toContain('document.edit');
    });

    it('refuses to hand out more than the sharer holds', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const guest = await actor([{ code: 'employee' }], 'HR');
      const other = await actor([{ code: 'employee' }], 'IT');
      const doc = await upload(head, await library(head, 'department'));
      // The guest may view and re-share, but not edit or download.
      const grant = await head.post(`/documents/${doc}/permissions`, {
        principal: { type: 'user', uuid: guest.uuid },
        permissions: ['document.view', 'document.share'],
      });
      expect(grant.status, JSON.stringify(grant.body)).toBe(201);

      const tooMuch = await share(guest, doc, other, { canEdit: true, canDownload: false });
      expect(tooMuch.status).toBe(403);
      expect(tooMuch.body.error.code).toBe('GRANT_EXCEEDS_OWN_ACCESS');
      expect((await share(guest, doc, other, { canDownload: true })).body.error.code).toBe(
        'GRANT_EXCEEDS_OWN_ACCESS',
      );
      expect((await share(guest, doc, other, { canDownload: false })).status).toBe(201);
      expect((await share(guest, doc, guest, { canDownload: false })).body.error.code).toBe(
        'CANNOT_SHARE_WITH_SELF',
      );
    });

    it('only the sharer or a permission manager can change or revoke a share', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const owner = await actor();
      const colleague = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'department'));
      const id = (await share(owner, doc, hr)).body.data[0].id as number;

      expect((await colleague.delete(`/shares/${id}`)).status).toBe(403);
      const changed = await owner.patch(`/shares/${id}`, { canEdit: true });
      expect(changed.status).toBe(200);
      expect(changed.body.data[0].canEdit).toBe(true);
      expect((await head.delete(`/shares/${id}`)).status).toBe(204);
      expect(await db('document_shares').where({ id }).first('revoked_by')).toEqual({ revoked_by: head.id });
    });

    it('shares with a department reach every member', async () => {
      const owner = await actor();
      const hr = await actor([{ code: 'employee' }], 'HR');
      const doc = await upload(owner, await library(owner, 'personal'));
      const hrId = (await db('departments').where({ code: 'HR' }).first<{ id: number }>('id')).id;
      const res = await owner.post('/shares', {
        targetType: 'document',
        targetUuid: doc,
        recipients: [{ type: 'department', id: hrId }],
      });
      expect(res.status).toBe(201);
      expect(res.body.data[0].recipient).toMatchObject({ type: 'department', name: 'Human Resources' });
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);
    });
  });

  describe('explicit permissions and inheritance', () => {
    it('lists own and inherited entries and their source', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const hr = await actor([{ code: 'employee' }], 'HR');
      const top = await folder(head, await library(head, 'department'), 'Projects');
      const inner = await folder(head, top, 'Alpha');
      await head.post(`/folders/${top}/permissions`, {
        principal: { type: 'user', uuid: hr.uuid },
        permissions: ['document.view', 'document.download'],
      });
      const list = await head.get(`/folders/${inner}/permissions`);
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ inheritPermissions: true, canChangeInheritance: true });
      expect(list.body.entries[0]).toMatchObject({
        principal: { type: 'user', key: hr.uuid },
        permissions: ['document.view', 'document.download'],
        inherited: true,
        via: { uuid: top, name: 'Projects' },
      });
      // Inherited entries are changed where they're set.
      const entryId = list.body.entries[0].id as number;
      expect((await head.delete(`/folders/${inner}/permissions/${entryId}`)).status).toBe(404);
      // Duplicate principal on the same item.
      const dup = await head.post(`/folders/${top}/permissions`, {
        principal: { type: 'user', uuid: hr.uuid },
        permissions: ['document.view'],
      });
      expect(dup.body.error.code).toBe('PERMISSION_EXISTS');
      // Viewing the list needs manage_permissions.
      expect((await hr.get(`/folders/${top}/permissions`)).status).toBe(403);
    });

    it('stopping inheritance cuts inherited entries; copying keeps them; restoring brings them back', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const hr = await actor([{ code: 'employee' }], 'HR');
      const top = await folder(head, await library(head, 'department'), 'Shared');
      const inner = await folder(head, top, 'Private');
      const doc = await upload(head, inner);
      await head.post(`/folders/${top}/permissions`, {
        principal: { type: 'user', uuid: hr.uuid },
        permissions: ['document.view'],
      });
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);

      const cut = await head.put(`/folders/${inner}/inheritance`, { inherit: false, copyInherited: false });
      expect(cut.status).toBe(200);
      expect(cut.body).toMatchObject({ inheritPermissions: false, entries: [] });
      expect((await hr.get(`/documents/${doc}`)).status).toBe(404);
      expect((await hr.get(`/folders/${inner}`)).status).toBe(404);
      expect((await hr.get(`/folders/${top}`)).status).toBe(200);
      // The search/list SQL agrees.
      expect((await hr.get('/search?q=report')).body.documents).toEqual([]);

      expect((await head.put(`/folders/${inner}/inheritance`, { inherit: true })).status).toBe(200);
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);

      const copied = await head.put(`/folders/${inner}/inheritance`, { inherit: false, copyInherited: true });
      expect(copied.body.entries).toEqual([
        expect.objectContaining({ inherited: false, permissions: ['document.view'] }),
      ]);
      expect((await hr.get(`/documents/${doc}`)).status).toBe(200);
      expect(
        await db('activity_logs').where({ action: 'folder.inheritance_stopped' }).count({ n: '*' }),
      ).toEqual([{ n: 2 }]);
    });

    it('library roots have nothing to inherit from', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const root = await library(head, 'department');
      expect((await head.put(`/folders/${root}/inheritance`, { inherit: false })).body.error.code).toBe(
        'ROOT_INHERITANCE',
      );
    });

    it('managers can’t grant permissions they don’t hold, and changes are audited', async () => {
      const deptAdmin = await actor([{ code: 'dept_admin', departmentCode: 'FIN' }]);
      const hr = await actor([{ code: 'employee' }], 'HR');
      const top = await folder(deptAdmin, await library(deptAdmin, 'department'), 'Contracts');
      const approve = await deptAdmin.post(`/folders/${top}/permissions`, {
        principal: { type: 'user', uuid: hr.uuid },
        permissions: ['document.view', 'document.approve'],
      });
      expect(approve.status).toBe(403);
      expect(approve.body.error.details.missing).toEqual(['document.approve']);

      const ok = await deptAdmin.post(`/folders/${top}/permissions`, {
        principal: { type: 'user', uuid: hr.uuid },
        permissions: ['document.edit'],
      });
      expect(ok.status).toBe(201);
      const entry = ok.body.entries[0];
      expect(entry.permissions).toEqual(['document.view', 'document.edit']); // view is implied
      const updated = await deptAdmin.patch(`/folders/${top}/permissions/${entry.id}`, {
        permissions: ['document.view'],
      });
      expect(updated.body.entries[0].permissions).toEqual(['document.view']);
      expect((await deptAdmin.delete(`/folders/${top}/permissions/${entry.id}`)).body.entries).toEqual([]);
      const actions = await db('activity_logs').where('action', 'like', 'permission.%').pluck('action');
      expect(actions.sort()).toEqual(['permission.changed', 'permission.granted', 'permission.revoked']);
    });

    it('rejects unknown and inactive principals', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const top = await folder(head, await library(head, 'department'), 'Misc');
      const ghost = await head.post(`/folders/${top}/permissions`, {
        principal: { type: 'group', id: 99_999 },
        permissions: ['document.view'],
      });
      expect(ghost.body.error.code).toBe('PRINCIPAL_NOT_FOUND');
      const role = await head.post(`/folders/${top}/permissions`, {
        principal: { type: 'role', code: 'viewer' },
        permissions: ['document.view'],
      });
      expect(role.status).toBe(201);
      expect(role.body.entries[0].principal).toMatchObject({ type: 'role', key: 'viewer' });
    });
  });

  describe('external links', () => {
    async function enable(on: boolean) {
      await db('system_settings')
        .insert({ setting_key: 'external_sharing_enabled', value: JSON.stringify(on), description: 'x' })
        .onConflict('setting_key')
        .merge(['value']);
      ctx.settings.invalidate();
    }
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    // resetData keeps system_settings, so start every test from the default (off).
    beforeEach(() => enable(false));
    afterAll(() => enable(false));

    it('are refused while external sharing is off', async () => {
      const admin = await actor([{ code: 'super_admin' }]);
      const doc = await upload(admin, await library(admin, 'company'));
      const res = await admin.post('/external-links', { documentUuid: doc, expiresAt: inDays(1) });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EXTERNAL_SHARING_DISABLED');
      expect((await admin.get('/sharing/settings')).body).toEqual({
        externalSharingEnabled: false,
        canCreateExternalLinks: false,
      });
    });

    it('work end to end: password, download cap, revoke and switch-off', async () => {
      await enable(true);
      const admin = await actor([{ code: 'super_admin' }]);
      const employee = await actor();
      const doc = await upload(admin, await library(admin, 'company'));
      expect((await employee.get('/sharing/settings')).body.canCreateExternalLinks).toBe(false);
      expect(
        (await employee.post('/external-links', { documentUuid: doc, expiresAt: inDays(1) })).status,
      ).toBe(403);
      expect(
        (await admin.post('/external-links', { documentUuid: doc, expiresAt: inDays(31) })).body.error.code,
      ).toBe('EXPIRY_TOO_FAR');

      const created = await admin.post('/external-links', {
        documentUuid: doc,
        expiresAt: inDays(7),
        canDownload: true,
        password: 'correct horse',
        maxDownloads: 1,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const token = (created.body.url as string).replace('/s/', '');
      expect(await db('external_share_links').where({ token_hash: token }).first()).toBeUndefined();

      const pub = (p: string) => request(app).get(`/api/v1/public/links/${p}`);
      const file = (body: object) =>
        request(app)
          .post(`/api/v1/public/links/${token}/file`)
          .send(body)
          .buffer(true)
          .parse(binary as never);

      expect((await pub(token)).body).toMatchObject({
        name: 'report.pdf',
        canDownload: true,
        canPreview: true,
        requiresPassword: true,
      });
      expect((await pub('x'.repeat(43))).status).toBe(404);
      expect((await file({})).status).toBe(401);
      expect((await file({ password: 'wrong password' })).status).toBe(401);
      const ok = await file({ password: 'correct horse' });
      expect(ok.status).toBe(200);
      expect(ok.headers['content-disposition']).toMatch(/^attachment;/);
      expect(Buffer.from(ok.body)).toEqual(PDF);
      // Download cap reached.
      expect((await file({ password: 'correct horse' })).status).toBe(404);
      expect((await pub(token)).status).toBe(404);

      // A second link: viewing works, the setting switch kills it, revoke is permanent.
      const view = await admin.post('/external-links', { documentUuid: doc, expiresAt: inDays(1) });
      const viewToken = (view.body.url as string).replace('/s/', '');
      const preview = await request(app)
        .post(`/api/v1/public/links/${viewToken}/file`)
        .send({ inline: true })
        .buffer(true)
        .parse(binary as never);
      expect(preview.status).toBe(200);
      expect(preview.headers['content-security-policy']).toContain("default-src 'none'");
      expect(
        (await request(app).post(`/api/v1/public/links/${viewToken}/file`).send({ inline: false })).status,
      ).toBe(403);

      await enable(false);
      expect((await pub(viewToken)).status).toBe(404);
      await enable(true);
      expect((await pub(viewToken)).status).toBe(200);
      expect((await admin.delete(`/external-links/${view.body.link.id}`)).status).toBe(204);
      expect((await pub(viewToken)).status).toBe(404);

      const actions = await db('activity_logs').where('action', 'like', 'external_link.%').pluck('action');
      expect(actions).toEqual(
        expect.arrayContaining([
          'external_link.created',
          'external_link.downloaded',
          'external_link.viewed',
          'external_link.revoked',
        ]),
      );
    });

    it('are refused for confidential documents and stop working if a folder becomes confidential', async () => {
      await enable(true);
      const admin = await actor([{ code: 'super_admin' }]);
      const secret = await folder(admin, await library(admin, 'company'), 'Secret');
      const doc = await upload(admin, secret);
      const link = await admin.post('/external-links', { documentUuid: doc, expiresAt: inDays(1) });
      expect(link.status).toBe(201);
      const token = (link.body.url as string).replace('/s/', '');
      await admin.patch(`/folders/${secret}`, { isConfidential: true });
      expect((await request(app).get(`/api/v1/public/links/${token}`)).status).toBe(404);
      expect((await admin.post('/external-links', { documentUuid: doc, expiresAt: inDays(1) })).status).toBe(
        403,
      );
    });
  });
});
