/**
 * Phase 8 gate: every action in the brief's notification list emits (uploads, shares,
 * modifications, approval requests and decisions, deletions, permission changes), the inbox API,
 * email delivery, overdue reminders, item activity, live push over Socket.IO, and an audit log
 * the runtime database account cannot change.
 */
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DEPARTMENTS, type RoleCode } from '@dmcs/shared';
import mysql from 'mysql2/promise';
import { pino } from 'pino';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import { applyAppGrants } from '../../src/db/grants.js';
import { parseMysqlUrl, type Knex } from '../../src/db/knex.js';
import { approvalsRouter } from '../../src/modules/approvals/approvals.routes.js';
import { remindOverdueApprovals } from '../../src/modules/approvals/reminders.job.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { libraryRouter } from '../../src/modules/library/library.routes.js';
import { DisabledScanner } from '../../src/modules/library/scanner.js';
import { StorageService } from '../../src/modules/library/storage.service.js';
import { EMAIL_DELAY_MS, sendNotificationEmails } from '../../src/modules/notifications/email.job.js';
import { notificationsRouter } from '../../src/modules/notifications/notifications.routes.js';
import { createSocketServer } from '../../src/modules/realtime/socket.server.js';
import { sharingRouter } from '../../src/modules/sharing/sharing.routes.js';
import { ensureStorageLayout } from '../../src/modules/storage/paths.js';
import { meRouter } from '../../src/modules/users/me.routes.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  TEST_DATABASE_URL,
  testContext,
} from '../helpers/testDb.js';

const PDF = (n = 0) =>
  Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n% ${n}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);

describe.skipIf(!hasTestDb)('notifications, realtime and audit (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext & { mailer: { sent: { to: string; subject: string; text: string; html?: string }[] } };
  let app: ReturnType<typeof createApp>;
  let storageRoot: string;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-notifications-'));
  });
  afterAll(async () => {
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
    ctx.scanner = new DisabledScanner();
    app = createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [
        authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }),
        meRouter(ctx),
        libraryRouter(ctx),
        sharingRouter(ctx, { publicPerMinute: 1000 }),
        approvalsRouter(ctx),
        notificationsRouter(ctx),
      ],
    });
    await createTestUser(db, { roles: [{ code: 'super_admin' }] });
  });

  async function actor(
    roles: { code: RoleCode; departmentCode?: string }[] = [{ code: 'employee' }],
    dept = 'FIN',
    firstName = 'Test',
  ) {
    const secret = generateTotpSecret();
    const user = await createTestUser(db, {
      departmentCode: dept,
      roles,
      firstName,
      mfaSecret: secret,
      mfaKey: ctx.mfaKey,
    });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: user.employeeId, password: DEFAULT_PASSWORD });
    const verify = await request(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpAt(secret, timeStep()) });
    expect(verify.status).toBe(200);
    const token = verify.body.accessToken as string;
    const auth = `Bearer ${token}`;
    const uuid = (await db('users').where({ id: user.id }).first<{ uuid: string }>('uuid')).uuid;
    return {
      ...user,
      uuid,
      token,
      get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', auth),
      post: (p: string, body?: object) =>
        request(app).post(`/api/v1${p}`).set('Authorization', auth).send(body),
      put: (p: string, body?: object) =>
        request(app).put(`/api/v1${p}`).set('Authorization', auth).send(body),
      patch: (p: string, body: object) =>
        request(app).patch(`/api/v1${p}`).set('Authorization', auth).send(body),
      del: (p: string) => request(app).delete(`/api/v1${p}`).set('Authorization', auth),
      upload: (url: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1${url}`)
          .set('Authorization', auth)
          .attach('files', data, { filename: name, contentType: 'application/pdf' }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  const deptRoot = async (a: Actor) => {
    const libs = (await a.get('/libraries')).body as { type: string; root: { uuid: string } }[];
    return libs.find((l) => l.type === 'department')!.root.uuid;
  };
  async function upload(a: Actor, folderUuid: string, name = 'report.pdf', n = 0): Promise<string> {
    const res = await a.upload(`/documents/upload?folderUuid=${folderUuid}`, name, PDF(n));
    expect(res.body.results?.[0]?.status, JSON.stringify(res.body)).toBe('uploaded');
    return res.body.results[0].document.uuid as string;
  }
  const inbox = (a: Actor) =>
    db('notifications').where({ user_id: a.id }).orderBy('id').select<
      {
        type: string;
        title: string;
        entity_uuid: string | null;
        email_pending: number;
        actor_id: number | null;
      }[]
    >('type', 'title', 'entity_uuid', 'email_pending', 'actor_id');
  const types = async (a: Actor) => (await inbox(a)).map((n) => n.type);

  // -------------------------------------------------------------------------
  it('every action in the notification list reaches the right people, and only them', async () => {
    const owner = await actor(undefined, 'FIN', 'Olu');
    const uploader = await actor(undefined, 'FIN', 'Ama');
    const follower = await actor(undefined, 'FIN', 'Kofi');
    const leaver = await actor(undefined, 'FIN', 'Yaw');
    const hr = await actor(undefined, 'HR', 'Efua');
    const hr2 = await actor(undefined, 'HR', 'Abena');
    // Super Admin: the only role that manages documents in every department.
    const admin = await actor([{ code: 'super_admin' }], 'ADM', 'Admin');

    // A folder owned by `owner`, followed (favourited) by `follower` and `leaver`.
    const folder = await owner.post('/folders', { parentUuid: await deptRoot(owner), name: 'Reports' });
    expect(folder.status).toBe(201);
    const folderUuid = folder.body.uuid as string;
    for (const a of [follower, leaver])
      expect((await a.post(`/favourites/folder/${folderUuid}`)).status).toBe(204);
    // `leaver` moves to HR and can no longer see the Finance library: no more notifications.
    const hrId = (await db('departments').where({ code: 'HR' }).first<{ id: number }>('id')).id;
    await db('users').where({ id: leaver.id }).update({ department_id: hrId });

    // 1. New upload → folder owner + folder followers who can still see it; never the uploader.
    const docUuid = await upload(uploader, folderUuid);
    expect(await types(owner)).toEqual(['document.uploaded']);
    expect(await types(follower)).toEqual(['document.uploaded']);
    expect(await types(leaver)).toEqual([]);
    expect(await types(uploader)).toEqual([]);
    const [n1] = await inbox(owner);
    expect(n1).toMatchObject({
      title: 'Ama User added “report.pdf” to “Reports”',
      entity_uuid: docUuid,
      actor_id: uploader.id,
    });

    // 2. Modification (new version) → document owner + document followers.
    expect((await follower.post(`/favourites/document/${docUuid}`)).status).toBe(204);
    const v2 = await owner.upload(`/documents/${docUuid}/versions`, 'report.pdf', PDF(2));
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    expect(await types(uploader)).toEqual(['document.updated']);
    expect((await types(follower)).at(-1)).toBe('document.updated');
    expect((await inbox(uploader))[0]!.title).toBe('Olu User uploaded a new version of “report.pdf”');

    // 3. Shared with an employee, and with a whole department.
    const share = await uploader.post('/shares', {
      targetType: 'document',
      targetUuid: docUuid,
      recipients: [{ type: 'user', uuid: hr.uuid }],
      canEdit: false,
      canDownload: true,
      message: 'For the audit',
    });
    expect(share.status, JSON.stringify(share.body)).toBe(201);
    expect(await inbox(hr)).toMatchObject([
      { type: 'share.received', title: 'Ama User shared “report.pdf” with you', entity_uuid: docUuid },
    ]);
    const deptShare = await owner.post('/shares', {
      targetType: 'folder',
      targetUuid: folderUuid,
      recipients: [{ type: 'department', id: hrId }],
      canEdit: false,
      canDownload: false,
    });
    expect(deptShare.status, JSON.stringify(deptShare.body)).toBe(201);
    expect((await types(hr2)).at(-1)).toBe('share.received');
    expect((await types(leaver)).at(-1)).toBe('share.received'); // now in HR

    // 4. Permission changes → the people the entry covers, and the item owner.
    const grant = await admin.post(`/documents/${docUuid}/permissions`, {
      principal: { type: 'user', uuid: hr2.uuid },
      permissions: ['document.view', 'document.download'],
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    expect((await types(hr2)).at(-1)).toBe('permission.granted');
    expect((await inbox(uploader)).at(-1)).toMatchObject({
      type: 'permission.changed',
      title: 'Admin User changed who can access “report.pdf”',
    });
    const entry = (
      grant.body.entries as { id: number; inherited: boolean; principal: { key: string } }[]
    ).find((e) => !e.inherited && e.principal.key === hr2.uuid)!;
    expect(
      (await admin.patch(`/documents/${docUuid}/permissions/${entry.id}`, { permissions: ['document.view'] }))
        .status,
    ).toBe(200);
    expect((await types(hr2)).at(-1)).toBe('permission.changed');
    expect((await admin.del(`/documents/${docUuid}/permissions/${entry.id}`)).status).toBe(200);
    expect((await inbox(hr2)).at(-1)).toMatchObject({ type: 'permission.revoked', entity_uuid: null });

    // 5. Deletion → owner + followers (told before their favourite is cleared).
    const before = (await types(follower)).length;
    expect((await owner.del(`/documents/${docUuid}`)).status).toBe(403); // not his document
    expect((await uploader.del(`/documents/${docUuid}`)).status).toBe(204);
    expect((await inbox(follower)).slice(before)).toMatchObject([
      { type: 'document.deleted', title: 'Ama User moved “report.pdf” to the Recycle Bin' },
    ]);
    expect(await types(owner)).not.toContain('document.deleted');

    // Folder deletion: its followers hear about it too.
    const sub = await owner.post('/folders', { parentUuid: folderUuid, name: 'Drafts' });
    await follower.post(`/favourites/folder/${sub.body.uuid as string}`);
    expect((await uploader.del(`/folders/${sub.body.uuid as string}`)).status).not.toBe(204); // not hers
    expect((await owner.del(`/folders/${sub.body.uuid as string}`)).status).toBe(204);
    expect((await inbox(follower)).at(-1)!.title).toBe(
      'Olu User moved the folder “Drafts” to the Recycle Bin',
    );

    // 6. Approval requests and decisions (detailed in approvals.test.ts).
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }], 'FIN', 'Head');
    await db('departments').where({ code: 'FIN' }).update({ head_user_id: head.id });
    const wf = await admin.post('/approval-workflows', {
      name: 'Sign-off',
      steps: [{ name: 'Head', approverType: 'department_head' }],
    });
    const doc2 = await upload(uploader, folderUuid, 'plan.pdf');
    const ap = await uploader.post(`/documents/${doc2}/approvals`, { workflowId: wf.body.id, title: 'Plan' });
    expect(ap.status).toBe(201);
    expect((await types(head)).at(-1)).toBe('approval.requested');
    await head.post(`/approvals/${ap.body.uuid as string}/decision`, { action: 'approve' });
    expect((await types(uploader)).at(-1)).toBe('approval.approved');

    // Nobody was ever told about their own action.
    const own = await db('notifications').whereRaw('actor_id = user_id').count<{ n: number }[]>({ n: '*' });
    expect(Number(own[0]!.n)).toBe(0);
  });

  // -------------------------------------------------------------------------
  it('inbox: list with filters and paging, unread count, mark read (own only)', async () => {
    const me = await actor();
    const other = await actor();
    const note = (userId: number, type: string, i: number) => ({
      user_id: userId,
      type,
      title: `${type} ${i}`,
      entity_type: 'document',
      entity_uuid: '00000000-0000-4000-8000-00000000000' + (i % 10),
    });
    await db('notifications').insert([
      ...Array.from({ length: 35 }, (_, i) => note(me.id, i % 2 ? 'share.received' : 'document.updated', i)),
      note(other.id, 'share.received', 99),
    ]);

    const page1 = await me.get('/notifications');
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(30);
    expect(page1.body.items[0]).toMatchObject({
      title: 'document.updated 34',
      category: 'documents',
      link: '/documents/00000000-0000-4000-8000-000000000004',
      read: false,
    });
    const page2 = await me.get(`/notifications?before=${page1.body.nextCursor as number}`);
    expect(page2.body.items).toHaveLength(5);
    expect(page2.body.nextCursor).toBeNull();
    const sharing = await me.get('/notifications?category=sharing&limit=100');
    expect(sharing.body.items).toHaveLength(17);
    expect((await me.get('/notifications?category=documents&limit=100')).body.items).toHaveLength(18);
    expect((await me.get('/notifications/count')).body).toEqual({ unread: 35 });

    // Marking someone else's notification does nothing.
    const theirs = (await db('notifications').where({ user_id: other.id }).first<{ id: number }>('id')).id;
    const r = await me.post('/notifications/read', { ids: [page1.body.items[0].id, theirs] });
    expect(r.body).toEqual({ updated: 1, unread: 34 });
    expect((await other.get('/notifications/count')).body).toEqual({ unread: 1 });
    expect((await me.get('/notifications?unread=true&limit=100')).body.items).toHaveLength(34);
    expect((await me.post('/notifications/read', { all: true })).body).toEqual({ updated: 34, unread: 0 });
    expect((await me.post('/notifications/read', {})).status).toBe(400);
    expect((await me.get('/notifications?category=nope')).status).toBe(400);
  });

  // -------------------------------------------------------------------------
  it('email: one digest per person, respecting preferences, read state and account status', async () => {
    const sharer = await actor(undefined, 'FIN', 'Ama');
    const a = await actor(undefined, 'FIN', 'Kwame');
    const b = await actor(undefined, 'FIN', 'Esi<script>');
    const c = await actor(undefined, 'FIN', 'Off');
    expect((await c.get('/me/notification-preferences')).body).toEqual({
      email: { approvals: true, sharing: true, permissions: true, documents: false },
    });
    const prefs = await c.put('/me/notification-preferences', { email: { sharing: false } });
    expect(prefs.body.email).toMatchObject({ sharing: false, approvals: true });
    expect((await c.put('/me/notification-preferences', { email: { nope: true } })).status).toBe(400);

    const root = await deptRoot(sharer);
    const docs = [await upload(sharer, root, 'one.pdf', 1), await upload(sharer, root, 'two.pdf', 2)];
    for (const d of docs)
      await sharer.post('/shares', {
        targetType: 'document',
        targetUuid: d,
        recipients: [a, b, c].map((x) => ({ type: 'user', uuid: x.uuid })),
        canEdit: false,
        canDownload: true,
      });
    expect((await inbox(a)).map((n) => n.email_pending)).toEqual([1, 1]);
    expect((await inbox(c)).map((n) => n.email_pending)).toEqual([0, 0]);
    // b reads one in the app before the email goes out.
    const first = (await b.get('/notifications')).body.items.at(-1).id as number;
    await b.post('/notifications/read', { ids: [first] });

    // Too early: nothing is sent yet.
    expect(await sendNotificationEmails(ctx, new Date())).toBe(0);
    const later = new Date(Date.now() + EMAIL_DELAY_MS + 5_000);
    expect(await sendNotificationEmails(ctx, later)).toBe(2);
    const toA = ctx.mailer.sent.find((m) => m.to === a.email)!;
    expect(toA.subject).toBe('2 new notifications in BLOJ Documents');
    expect(toA.text).toContain(`http://localhost:5173/documents/${docs[0]}`);
    const toB = ctx.mailer.sent.find((m) => m.to === b.email)!;
    expect(toB.subject).toBe('Ama User shared “two.pdf” with you');
    expect(toB.html).toContain('Esi&lt;script&gt;');
    expect(toB.html).not.toContain('<script>');
    expect(ctx.mailer.sent.find((m) => m.to === c.email)).toBeUndefined();
    // Sent once only.
    expect(await sendNotificationEmails(ctx, later)).toBe(0);
    expect(
      await db('notifications').where({ user_id: a.id }).whereNotNull('emailed_at').count({ n: '*' }),
    ).toEqual([{ n: 2 }]);

    // Deactivated accounts get nothing.
    await db('users').where({ id: a.id }).update({ status: 'deactivated' });
    await sharer.post('/shares', {
      targetType: 'document',
      targetUuid: docs[0],
      recipients: [{ type: 'user', uuid: b.uuid }],
      canEdit: true,
      canDownload: true,
    });
    await db('notifications').insert({ user_id: a.id, type: 'share.received', title: 'x', email_pending: 1 });
    ctx.mailer.sent.length = 0;
    await sendNotificationEmails(ctx, new Date(Date.now() + EMAIL_DELAY_MS + 5_000));
    expect(ctx.mailer.sent.map((m) => m.to)).toEqual([b.email]);
    expect(await db('notifications').where({ email_pending: 1 }).count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  // -------------------------------------------------------------------------
  it('overdue approval steps remind their approvers once', async () => {
    const admin = await actor([{ code: 'company_admin' }], 'ADM');
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
    await db('departments').where({ code: 'FIN' }).update({ head_user_id: head.id });
    const submitter = await actor();
    const wf = await admin.post('/approval-workflows', {
      name: 'Quick',
      steps: [{ name: 'Head', approverType: 'department_head', dueInHours: 1 }],
    });
    const docUuid = await upload(submitter, await deptRoot(submitter));
    const ap = await submitter.post(`/documents/${docUuid}/approvals`, {
      workflowId: wf.body.id,
      title: 'Budget',
    });
    expect(await remindOverdueApprovals(ctx)).toBe(0);
    const inTwoHours = new Date(Date.now() + 2 * 3_600_000);
    expect(await remindOverdueApprovals(ctx, inTwoHours)).toBe(1);
    expect((await inbox(head)).at(-1)).toMatchObject({
      type: 'approval.overdue',
      title: 'Overdue: “Budget” is waiting for your review',
      entity_uuid: ap.body.uuid,
    });
    expect(await remindOverdueApprovals(ctx, inTwoHours)).toBe(0);
    expect(await types(submitter)).not.toContain('approval.overdue');
  });

  // -------------------------------------------------------------------------
  it('item activity: viewers see the history; access details only for permission managers', async () => {
    const owner = await actor();
    const colleague = await actor();
    const outsider = await actor(undefined, 'HR');
    const admin = await actor([{ code: 'super_admin' }], 'ADM');
    const companyAdmin = await actor([{ code: 'company_admin' }], 'ADM');
    const docUuid = await upload(owner, await deptRoot(owner));
    await owner.upload(`/documents/${docUuid}/versions`, 'report.pdf', PDF(3));
    await owner.post('/shares', {
      targetType: 'document',
      targetUuid: docUuid,
      recipients: [{ type: 'user', uuid: outsider.uuid }],
      canEdit: false,
      canDownload: false,
    });
    const q = `/activity?entityType=document&entityUuid=${docUuid}`;
    const seen = await colleague.get(q);
    expect(seen.status).toBe(200);
    expect(seen.body.map((e: { action: string }) => e.action)).toEqual([
      'document.version_uploaded',
      'document.uploaded',
    ]);
    expect(seen.body[0]).toMatchObject({ actor: { uuid: owner.uuid }, details: { versionNumber: 2 } });
    expect(seen.body[0]).not.toHaveProperty('ip');
    const managed = await admin.get(q);
    expect(managed.body.map((e: { action: string }) => e.action)).toContain('share.created');
    // A Company Admin outside the department can't see the item at all.
    expect((await companyAdmin.get(q)).status).toBe(404);
    expect((await actor(undefined, 'IT').then((x) => x.get(q))).status).toBe(404);
    expect((await colleague.get('/activity?entityType=user&entityUuid=' + docUuid)).status).toBe(400);
  });

  // -------------------------------------------------------------------------
  describe('live push (Socket.IO)', () => {
    let server: Server;
    let url: string;
    const sockets: Socket[] = [];

    beforeEach(async () => {
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((r) => server.once('listening', () => r()));
      createSocketServer(server, ctx);
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(async () => {
      for (const s of sockets.splice(0)) s.disconnect();
      await new Promise((r) => server.close(r));
    });

    const open = (token: string, headers?: Record<string, string>) => {
      const s = connect(url, {
        path: '/socket.io',
        auth: { token },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
        extraHeaders: headers,
      });
      sockets.push(s);
      return s;
    };
    const connected = (s: Socket) =>
      new Promise<void>((resolve, reject) => {
        s.once('connect', () => resolve());
        s.once('connect_error', (e) => reject(e));
      });
    const failure = (s: Socket) =>
      new Promise<{ message: string; data?: { code: string } }>((resolve) =>
        s.once('connect_error', (e) => resolve(e as never)),
      );
    const next = <T>(s: Socket, event: string) =>
      new Promise<T>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no ${event}`)), 5_000);
        s.once(event, (payload: T) => {
          clearTimeout(t);
          resolve(payload);
        });
      });

    it('authenticates the handshake, pushes notifications and document updates, and ends revoked sessions', async () => {
      const owner = await actor(undefined, 'FIN', 'Ama');
      const viewer = await actor(undefined, 'FIN', 'Kofi');
      const outsider = await actor(undefined, 'HR');

      // Bad or missing tokens, and foreign origins, are refused.
      expect((await failure(open('nope'))).data?.code).toBe('UNAUTHENTICATED');
      const foreign = open(owner.token, { Origin: 'https://evil.example' });
      expect((await failure(foreign)).message).toBeTruthy();

      const s = open(viewer.token, { Origin: 'http://localhost:5173' });
      await connected(s);
      const docUuid = await upload(owner, await deptRoot(owner));

      // notification:new arrives when someone shares with the viewer.
      const pushed = next<{ type: string; title: string; link: string }>(s, 'notification:new');
      await owner.post('/shares', {
        targetType: 'document',
        targetUuid: docUuid,
        recipients: [{ type: 'user', uuid: viewer.uuid }],
        canEdit: false,
        canDownload: true,
      });
      expect(await pushed).toEqual({
        type: 'share.received',
        category: 'sharing',
        title: 'Ama User shared “report.pdf” with you',
        link: `/documents/${docUuid}`,
      });
      const read = next(s, 'notification:read');
      await viewer.post('/notifications/read', { all: true });
      await read;

      // Document rooms: only for people who can view the document.
      expect(await s.emitWithAck('doc:join', docUuid)).toEqual({ ok: true });
      expect(await s.emitWithAck('doc:join', 'not-a-uuid')).toEqual({ ok: false });
      const o = open(outsider.token);
      await connected(o);
      expect(await o.emitWithAck('doc:join', docUuid)).toEqual({ ok: false });
      const updated = next<{ uuid: string; versionNumber: number }>(s, 'document:updated');
      await owner.upload(`/documents/${docUuid}/versions`, 'report.pdf', PDF(5));
      expect(await updated).toEqual({ uuid: docUuid, versionNumber: 2 });

      // auth:refresh only accepts a token for the same session.
      expect(await s.emitWithAck('auth:refresh', viewer.token)).toEqual({ ok: true });
      expect(await s.emitWithAck('auth:refresh', owner.token)).toMatchObject({ ok: false });

      // "Sign out everywhere" ends the live connection at once.
      const revoked = next<{ reason: string }>(s, 'session:revoked');
      const gone = next(s, 'disconnect');
      expect((await viewer.post('/auth/logout-all')).status).toBeLessThan(300);
      expect(await revoked).toEqual({ reason: 'signed_out' });
      await gone;
      // …and the old token can't reconnect.
      expect((await failure(open(viewer.token))).data?.code).toBe('SESSION_REVOKED');
    });
  });

  // -------------------------------------------------------------------------
  it('the runtime database account can add audit rows but never change or delete them', async () => {
    const { database, host, port } = parseMysqlUrl(TEST_DATABASE_URL!);
    const user = 'dmcs_app_audit_test';
    const password = 'Audit-test-' + Math.random().toString(36).slice(2) + 'A1!';
    await db.raw(`DROP USER IF EXISTS '${user}'@'%'`);
    await db.raw(`CREATE USER '${user}'@'%' IDENTIFIED BY ?`, [password]);
    try {
      expect(await applyAppGrants(db, database, user, '%')).toBeGreaterThan(20);
      // Re-running is safe.
      await applyAppGrants(db, database, user, '%');
      const conn = await mysql.createConnection({
        host,
        port,
        user,
        password,
        database,
        ssl: process.env.DB_SSL_CA ? { ca: await fs.readFile(process.env.DB_SSL_CA, 'utf8') } : undefined,
      });
      try {
        await conn.query(`INSERT INTO activity_logs (action) VALUES ('test.audit_row')`);
        const [rows] = await conn.query(`SELECT id FROM activity_logs WHERE action = 'test.audit_row'`);
        expect(rows).toHaveLength(1);
        await expect(conn.query(`UPDATE activity_logs SET action = 'tampered'`)).rejects.toMatchObject({
          code: 'ER_TABLEACCESS_DENIED_ERROR',
        });
        await expect(conn.query(`DELETE FROM activity_logs`)).rejects.toMatchObject({
          code: 'ER_TABLEACCESS_DENIED_ERROR',
        });
        await expect(conn.query(`TRUNCATE TABLE activity_logs`)).rejects.toMatchObject({
          code: 'ER_TABLEACCESS_DENIED_ERROR',
        });
        await expect(conn.query(`DROP TABLE activity_logs`)).rejects.toMatchObject({
          code: 'ER_TABLEACCESS_DENIED_ERROR',
        });
        // Ordinary tables stay fully writable.
        await conn.query(`UPDATE notifications SET read_at = NOW() WHERE id = 0`);
        await conn.query(`DELETE FROM notifications WHERE id = 0`);
        await expect(conn.query(`SELECT * FROM knex_migrations`)).rejects.toMatchObject({
          code: 'ER_TABLEACCESS_DENIED_ERROR',
        });
      } finally {
        await conn.end();
      }
    } finally {
      await db.raw(`DROP USER IF EXISTS '${user}'@'%'`);
    }
  });
});
