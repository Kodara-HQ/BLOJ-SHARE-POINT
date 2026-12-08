/**
 * Phase 9 gate: the dashboard and every admin figure match independent SQL over the same data,
 * admin-only routes reject everyone without the matching permission, and the operations jobs
 * (retention, Recycle Bin purge, Temporary cleanup) do what the policies say.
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
import { adminRouter } from '../../src/modules/admin/admin.routes.js';
import { csvCell } from '../../src/modules/admin/audit.admin.service.js';
import { applyRetentionPolicies } from '../../src/modules/admin/retention.service.js';
import { approvalsRouter } from '../../src/modules/approvals/approvals.routes.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { dashboardRouter } from '../../src/modules/dashboard/dashboard.routes.js';
import { cleanTemporaryFiles, purgeRecycleBin, TEMP_MAX_AGE_MS } from '../../src/modules/jobs/maintenance.js';
import { libraryRouter } from '../../src/modules/library/library.routes.js';
import { DisabledScanner } from '../../src/modules/library/scanner.js';
import { StorageService } from '../../src/modules/library/storage.service.js';
import { notificationsRouter } from '../../src/modules/notifications/notifications.routes.js';
import { sharingRouter } from '../../src/modules/sharing/sharing.routes.js';
import { ensureStorageLayout, STORAGE_DIRS } from '../../src/modules/storage/paths.js';
import { meRouter } from '../../src/modules/users/me.routes.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

const PDF = (n = 0) =>
  Buffer.from(
    `%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n% ${'x'.repeat(n)}\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
  );
const num = (v: unknown) => Number(v ?? 0);

describe.skipIf(!hasTestDb)('dashboard, administration and operations jobs (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let storageRoot: string;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-admin-ops-'));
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
    ctx.env = { ...ctx.env, STORAGE_ROOT: storageRoot, CLAMAV_ENABLED: false };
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
        dashboardRouter(ctx),
        adminRouter(ctx),
      ],
    });
    // Owns the shared library roots, as in production.
    await createTestUser(db, { roles: [{ code: 'super_admin' }] });
  });

  async function actor(
    roles: { code: RoleCode; departmentCode?: string }[] = [{ code: 'employee' }],
    dept = 'FIN',
  ) {
    const secret = generateTotpSecret();
    const user = await createTestUser(db, {
      departmentCode: dept,
      roles,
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
    const auth = `Bearer ${verify.body.accessToken as string}`;
    const uuid = (await db('users').where({ id: user.id }).first<{ uuid: string }>('uuid')).uuid;
    return {
      ...user,
      uuid,
      get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', auth),
      post: (p: string, body?: object) =>
        request(app).post(`/api/v1${p}`).set('Authorization', auth).send(body),
      put: (p: string, body?: object) =>
        request(app).put(`/api/v1${p}`).set('Authorization', auth).send(body),
      patch: (p: string, body: object) =>
        request(app).patch(`/api/v1${p}`).set('Authorization', auth).send(body),
      del: (p: string) => request(app).delete(`/api/v1${p}`).set('Authorization', auth),
      upload: (folderUuid: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1/documents/upload?folderUuid=${folderUuid}`)
          .set('Authorization', auth)
          .attach('files', data, { filename: name, contentType: 'application/pdf' }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  /** The user's personal or company library, or the library of department `code`. */
  const root = async (a: Actor, type: 'personal' | 'company' | string) => {
    const libs = (await a.get('/libraries')).body as {
      type: string;
      root: { uuid: string; department: { code: string } | null };
    }[];
    const lib =
      type === 'personal' || type === 'company'
        ? libs.find((l) => l.type === type)
        : libs.find((l) => l.type === 'department' && l.root.department?.code === type);
    return lib!.root.uuid;
  };
  async function upload(a: Actor, folderUuid: string, name: string, n = 0): Promise<string> {
    const res = await a.upload(folderUuid, name, PDF(n));
    expect(res.body.results?.[0]?.status, JSON.stringify(res.body)).toBe('uploaded');
    return res.body.results[0].document.uuid as string;
  }
  const deptId = async (code: string) =>
    (await db('departments').where({ code }).first<{ id: number }>('id')).id;

  it('dashboard figures match the database and only cover what the user can see', async () => {
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const finMate = await actor([{ code: 'employee' }], 'FIN');
    const hr = await actor([{ code: 'employee' }], 'HR');
    const finRoot = await root(fin, 'FIN');
    const sub = await fin.post('/folders', { parentUuid: finRoot, name: 'Budgets' });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    const a = await upload(fin, finRoot, 'a.pdf', 10);
    await upload(finMate, sub.body.uuid as string, 'b.pdf', 500);
    const gone = await upload(fin, finRoot, 'gone.pdf', 20);
    expect((await fin.del(`/documents/${gone}`)).status).toBe(204);
    await upload(hr, await root(hr, 'HR'), 'secret.pdf', 900);
    await upload(fin, await root(fin, 'personal'), 'mine.pdf', 3);

    // Someone editing a.pdf right now.
    const aId = (await db('documents').where({ uuid: a }).first<{ id: number }>('id')).id;
    await db('document_collaborators').insert({
      document_id: aId,
      user_id: finMate.id,
      edit_key: 'k1',
      connected_at: new Date(),
      last_seen_at: new Date(),
    });
    await db('departments').where({ code: 'FIN' }).update({ storage_quota_bytes: 10_000_000 });

    const res = await fin.get('/dashboard');
    expect(res.status).toBe(200);
    const d = res.body;

    const finDept = await deptId('FIN');
    // Independent SQL: live Finance documents plus the user's own personal library.
    const expectedDocs = await db('documents')
      .whereNull('deleted_at')
      .where((w) => w.where('department_id', finDept).orWhere('storage_area', `PERSONAL/${fin.id}`))
      .select('size_bytes');
    expect(d.totals.documents).toBe(expectedDocs.length);
    expect(d.totals.documents).toBe(3);
    expect(d.totals.storageBytes).toBe(expectedDocs.reduce((s, r) => s + num(r.size_bytes), 0));
    expect(d.totals.folders).toBe(1);
    expect(d.totals.pendingApprovals).toBe(0);
    const names = (d.recentUploads as { name: string }[]).map((x) => x.name).sort();
    expect(names).toEqual(['a.pdf', 'b.pdf', 'mine.pdf']);

    const used = await db('document_versions as v')
      .join('documents as d', 'd.id', 'v.document_id')
      .where('d.department_id', finDept)
      .sum({ total: 'v.size_bytes' });
    expect(d.quota).toEqual({
      department: 'Finance',
      usedBytes: num(used[0]!.total),
      quotaBytes: 10_000_000,
    });

    expect(d.myDepartment.code).toBe('FIN');
    const members = await db('users').where({ department_id: finDept, status: 'active' }).count({ n: '*' });
    expect(d.myDepartment.memberCount).toBe(num(members[0]!.n));
    expect((d.myDepartment.latestDocuments as { name: string }[]).map((x) => x.name).sort()).toEqual([
      'a.pdf',
      'b.pdf',
    ]);

    const activityDocs = (d.recentActivity as { document: { name: string } }[]).map((x) => x.document.name);
    expect(activityDocs).toContain('a.pdf');
    expect(activityDocs).not.toContain('secret.pdf');
    expect(d.activeCollaborators).toEqual([
      { document: { uuid: a, name: 'a.pdf' }, users: [{ uuid: finMate.uuid, displayName: 'Test User' }] },
    ]);

    // HR sees none of Finance's numbers.
    const h = (await hr.get('/dashboard')).body;
    expect(h.totals.documents).toBe(1);
    expect(h.activeCollaborators).toEqual([]);
    expect(h.quota).toBeNull();
  });

  it('shared library roots are never owned by whoever opened the app first', async () => {
    await db('users')
      .update({ status: 'deactivated' })
      .whereIn(
        'id',
        db('user_roles as ur')
          .join('roles as r', 'r.id', 'ur.role_id')
          .where('r.code', 'super_admin')
          .select('ur.user_id'),
      );
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const before = (await fin.get('/libraries')).body as { type: string }[];
    expect(before.map((l) => l.type)).toEqual(['personal']);
    expect(
      await db('folders').where({ owner_id: fin.id }).whereNot('library_type', 'personal').first(),
    ).toBeUndefined();

    await db('users').update({ status: 'active' }).whereNot({ id: fin.id });
    const libs = (await fin.get('/libraries')).body as {
      type: string;
      root: { department: { code: string } | null; effectivePermissions: string[] };
    }[];
    // Only Finance's library is visible, and the employee can work in it without owning it.
    const departments = libs.filter((l) => l.type === 'department');
    expect(departments.map((l) => l.root.department?.code)).toEqual(['FIN']);
    expect(departments[0]!.root.effectivePermissions).toContain('document.upload');
    expect(
      await db('folders').where({ owner_id: fin.id }).whereNot('library_type', 'personal').first(),
    ).toBeUndefined();
  });

  it('admin-only routes reject everyone without the matching permission', async () => {
    const employee = await actor([{ code: 'employee' }]);
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
    const company = await actor([{ code: 'company_admin' }]);
    const superAdmin = await actor([{ code: 'super_admin' }]);
    const routes: [string, (a: Actor) => request.Test][] = [
      ['overview', (a) => a.get('/admin/overview')],
      ['audit', (a) => a.get('/admin/audit')],
      ['audit export', (a) => a.get('/admin/audit/export')],
      ['login history', (a) => a.get('/admin/login-history')],
      ['settings', (a) => a.get('/admin/settings')],
      ['settings put', (a) => a.put('/admin/settings', { recycle_bin_days: 31 })],
      ['retention list', (a) => a.get('/admin/retention-policies')],
      [
        'retention create',
        (a) => a.post('/admin/retention-policies', { name: 'x', retainDays: 10, action: 'archive' }),
      ],
      ['retention update', (a) => a.patch('/admin/retention-policies/999', { name: 'y' })],
      ['backups', (a) => a.get('/admin/backups')],
    ];
    const all = routes.map(([n]) => n);
    const allowed: Record<string, string[]> = {
      employee: [],
      head: ['audit', 'audit export', 'login history'],
      company: all.filter((n) => !n.startsWith('settings')),
      superAdmin: all,
    };
    for (const [who, a] of Object.entries({ employee, head, company, superAdmin })) {
      for (const [name, call] of routes) {
        const res = await call(a);
        if (allowed[who]!.includes(name)) {
          // Allowed through (the update targets a policy that doesn't exist).
          expect([200, 201, 404], `${who} ${name}`).toContain(res.status);
        } else {
          expect(res.status, `${who} ${name}`).toBe(403);
        }
      }
    }
    // Unauthenticated requests never reach the handlers.
    expect((await request(app).get('/api/v1/admin/overview')).status).toBe(401);
    expect((await request(app).get('/api/v1/dashboard')).status).toBe(401);
  });

  it('admin overview figures match independent SQL', async () => {
    const admin = await actor([{ code: 'company_admin' }]);
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const hr = await actor([{ code: 'employee' }], 'HR');
    await createTestUser(db, { status: 'pending', departmentCode: 'HR' });
    await createTestUser(db, { status: 'deactivated', departmentCode: 'FIN' });
    const doc = await upload(fin, await root(fin, 'FIN'), 'f1.pdf', 100);
    await upload(fin, await root(fin, 'FIN'), 'f2.pdf', 50);
    await upload(hr, await root(hr, 'HR'), 'h1.pdf', 70);
    await upload(fin, await root(fin, 'personal'), 'p.pdf', 5);
    expect((await fin.del(`/documents/${doc}`)).status).toBe(204);
    await request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: fin.employeeId, password: 'wrong-password-123' });
    await db('backup_runs').insert([
      { job: 'mysql_dump', target: 'local', status: 'failed', started_at: new Date(Date.now() - 7_200_000) },
      { job: 'mysql_dump', target: 'local', status: 'success', started_at: new Date(), bytes: 1234 },
      { job: 'files_snapshot', target: 'nas', status: 'warning', started_at: new Date(), message: 'slow' },
    ]);

    const res = await admin.get('/admin/overview');
    expect(res.status).toBe(200);
    const o = res.body;

    const users = await db('users').select<{ status: string }[]>('status');
    expect(o.users.total).toBe(users.length);
    for (const s of ['active', 'pending', 'locked', 'deactivated'])
      expect(o.users[s], s).toBe(users.filter((u) => u.status === s).length);

    type Area = {
      area: string;
      documents: number;
      inRecycleBin: number;
      currentBytes: number;
      totalBytes: number;
    };
    const area = (code: string) => (o.storage.areas as Area[]).find((x) => x.area === code)!;
    for (const code of ['FIN', 'HR']) {
      const live = await db('documents')
        .where({ storage_area: code })
        .whereNull('deleted_at')
        .select('size_bytes');
      const binned = await db('documents')
        .where({ storage_area: code })
        .whereNotNull('deleted_at')
        .count({ n: '*' });
      const versions = await db('document_versions as v')
        .join('documents as d', 'd.id', 'v.document_id')
        .where('d.storage_area', code)
        .sum({ t: 'v.size_bytes' });
      expect(area(code).documents, code).toBe(live.length);
      expect(area(code).inRecycleBin, code).toBe(num(binned[0]!.n));
      expect(area(code).currentBytes, code).toBe(live.reduce((s, r) => s + num(r.size_bytes), 0));
      expect(area(code).totalBytes, code).toBe(num(versions[0]!.t));
    }
    expect(area('FIN').inRecycleBin).toBe(1);
    expect(area('PERSONAL').documents).toBe(1);
    const allVersions = await db('document_versions').sum({ t: 'size_bytes' });
    expect(o.storage.totalBytes).toBe(num(allVersions[0]!.t));

    const today = new Date().toISOString().slice(0, 10);
    const uploadsToday = await db('document_versions').where({ source: 'upload' }).count({ n: '*' });
    expect(o.uploadsPerDay).toHaveLength(14);
    expect(o.uploadsPerDay.at(-1)).toMatchObject({ day: today, uploads: num(uploadsToday[0]!.n) });

    const sessions = await db('sessions')
      .whereNull('revoked_at')
      .where('expires_at', '>', new Date())
      .countDistinct({ n: 'family_id' });
    expect(o.activeSessions).toBe(num(sessions[0]!.n));
    const failed = await db('login_history').where({ success: 0 }).count({ n: '*' });
    expect(o.failedLogins24h).toBe(num(failed[0]!.n));
    expect(o.failedLogins24h).toBeGreaterThan(0);
    expect(o.health).toEqual({
      database: 'ok',
      storage: 'ok',
      malwareScanner: 'disabled',
      documentServer: 'disabled',
    });
    expect(o.lastBackups).toEqual([
      expect.objectContaining({ job: 'mysql_dump', status: 'success', bytes: 1234 }),
      expect.objectContaining({ job: 'files_snapshot', status: 'warning', message: 'slow' }),
    ]);

    const backups = await admin.get('/admin/backups?job=mysql_dump');
    expect(backups.body.items.map((b: { status: string }) => b.status)).toEqual(['success', 'failed']);
  });

  it('activity log: filters, department scope and a safe, audited CSV export', async () => {
    const superAdmin = await actor([{ code: 'super_admin' }]);
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const hr = await actor([{ code: 'employee' }], 'HR');
    await upload(fin, await root(fin, 'FIN'), '=HYPERLINK(x).pdf');
    await upload(hr, await root(hr, 'HR'), 'hr.pdf');
    const finId = await deptId('FIN');

    const all = await superAdmin.get('/admin/audit?action=document.&limit=200');
    expect(all.status).toBe(200);
    const expected = await db('activity_logs').where('action', 'like', 'document.%').count({ n: '*' });
    expect(all.body.items).toHaveLength(num(expected[0]!.n));

    // The Department Head only sees rows about Finance, and can't ask for HR.
    const scoped = await head.get('/admin/audit?limit=200');
    expect(scoped.body.items.length).toBeGreaterThan(0);
    expect(
      scoped.body.items.every((r: { department: { id: number } | null }) => r.department?.id === finId),
    ).toBe(true);
    expect((await head.get(`/admin/audit?department=${await deptId('HR')}`)).status).toBe(403);

    const byActor = await superAdmin.get(`/admin/audit?actor=${hr.uuid}`);
    expect(byActor.body.items.length).toBeGreaterThan(0);
    expect(byActor.body.items.every((r: { actor: { uuid: string } }) => r.actor.uuid === hr.uuid)).toBe(true);

    const page1 = await superAdmin.get('/admin/audit?limit=2');
    expect(page1.body.items).toHaveLength(2);
    const page2 = await superAdmin.get(`/admin/audit?limit=2&before=${page1.body.nextCursor}`);
    expect(page2.body.items[0].id).toBeLessThan(page1.body.items[1].id);

    const csv = await superAdmin.get('/admin/audit/export?action=document.uploaded');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename="activity-log-/);
    const lines = csv.text.replace(String.fromCharCode(0xfeff), '').trim().split(/\r?\n/);
    expect(lines[0]).toMatch(/^Time \(UTC\),Actor/);
    expect(lines).toHaveLength(3);
    // The formula-looking name is neutralised.
    expect(csv.text).toContain(",'=HYPERLINK(x).pdf,");
    expect(
      await db('activity_logs').where({ action: 'audit.exported', actor_id: superAdmin.id }).first(),
    ).toBeTruthy();
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
  });

  it('login history lists failed attempts, scoped to the auditor’s departments', async () => {
    const superAdmin = await actor([{ code: 'super_admin' }]);
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const hr = await actor([{ code: 'employee' }], 'HR');
    for (const employeeId of [fin.employeeId, hr.employeeId, 'NOBODY-1'])
      await request(app).post('/api/v1/auth/login').send({ employeeId, password: 'not-the-password-1' });

    const failed = await superAdmin.get('/admin/login-history?failed=true');
    expect(failed.status).toBe(200);
    expect(failed.body.items.map((r: { identifier: string }) => r.identifier).sort()).toEqual(
      [fin.employeeId, hr.employeeId, 'NOBODY-1'].sort(),
    );
    expect(failed.body.items.every((r: { success: boolean }) => !r.success)).toBe(true);
    expect(failed.body.summary.failed24h).toBe(3);
    expect(failed.body.summary.topSources[0].failures).toBe(3);

    const scoped = await head.get('/admin/login-history?failed=true');
    expect(scoped.body.items.map((r: { identifier: string }) => r.identifier)).toEqual([fin.employeeId]);
    const one = await superAdmin.get(`/admin/login-history?account=${encodeURIComponent(hr.employeeId)}`);
    expect(one.body.items.length).toBeGreaterThan(0);
    expect(one.body.items.every((r: { identifier: string }) => r.identifier === hr.employeeId)).toBe(true);
  });

  it('settings: super admin only, validated, audited, effective at once, no secrets', async () => {
    const superAdmin = await actor([{ code: 'super_admin' }]);
    const before = await superAdmin.get('/admin/settings');
    expect(before.status).toBe(200);
    expect(JSON.stringify(before.body)).not.toMatch(/secret|password|jwt/i);
    expect(before.body.environment).toMatchObject({ smtpConfigured: false, malwareScanningEnabled: false });
    const value = (body: { settings: { key: string; value: unknown }[] }, key: string) =>
      body.settings.find((s) => s.key === key)!.value;
    expect(value(before.body, 'recycle_bin_days')).toBe(30);

    expect((await superAdmin.put('/admin/settings', { recycle_bin_days: 0 })).status).toBe(400);
    expect((await superAdmin.put('/admin/settings', { unknown_key: 1 })).status).toBe(400);
    expect((await superAdmin.put('/admin/settings', { mfa_required_roles: ['company_admin'] })).status).toBe(
      400,
    );
    expect((await superAdmin.put('/admin/settings', {})).status).toBe(400);

    const res = await superAdmin.put('/admin/settings', {
      recycle_bin_days: 14,
      external_sharing_enabled: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.settings.find((s: { key: string }) => s.key === 'recycle_bin_days')).toMatchObject({
      value: 14,
      defaultValue: 30,
      updatedBy: { uuid: superAdmin.uuid },
    });
    expect(await ctx.settings.get('recycle_bin_days')).toBe(14);
    expect(await ctx.settings.get('external_sharing_enabled')).toBe(true);
    const audit = await db('activity_logs')
      .where({ action: 'settings.updated' })
      .first<{ details: unknown }>('details');
    const details = typeof audit!.details === 'string' ? JSON.parse(audit!.details) : audit!.details;
    expect(details.changes.recycle_bin_days).toEqual({ from: 30, to: 14 });
  });

  it('retention policies: CRUD, live match counts and the hourly job', async () => {
    const admin = await actor([{ code: 'company_admin' }]);
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const finRoot = await root(fin, 'FIN');
    const old1 = await upload(fin, finRoot, 'old-1.pdf');
    const old2 = await upload(fin, finRoot, 'old-2.pdf');
    const fresh = await upload(fin, finRoot, 'fresh.pdf');
    const held = await upload(fin, finRoot, 'held.pdf');
    const longAgo = new Date(Date.now() - 400 * 86_400_000);
    await db('documents')
      .whereIn('uuid', [old1, old2, held])
      .update({ created_at: longAgo, last_modified_at: longAgo });
    await db('documents')
      .where({ uuid: held })
      .update({ retention_until: new Date(Date.now() + 30 * 86_400_000) });

    expect(
      (await admin.post('/admin/retention-policies', { name: 'x', retainDays: 0, action: 'archive' })).status,
    ).toBe(400);
    const created = await admin.post('/admin/retention-policies', {
      name: 'Finance 1 year',
      departmentId: await deptId('FIN'),
      retainDays: 365,
      action: 'move_to_recycle_bin',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    // held.pdf is under a "keep until" date.
    expect(created.body).toMatchObject({ isActive: true, matchingDocuments: 2, department: { code: 'FIN' } });
    const flag = await admin.post('/admin/retention-policies', {
      name: 'Review everything after 300 days',
      retainDays: 300,
      action: 'flag_for_review',
      isActive: false,
    });
    expect(flag.body.matchingDocuments).toBe(3);

    expect(await applyRetentionPolicies(ctx)).toBe(2);
    const docs = await db('documents')
      .whereIn('uuid', [old1, old2, fresh, held])
      .select<{ uuid: string; deleted_at: Date | null; purge_after: Date | null }[]>(
        'uuid',
        'deleted_at',
        'purge_after',
      );
    expect(
      docs
        .filter((d) => d.deleted_at)
        .map((d) => d.uuid)
        .sort(),
    ).toEqual([old1, old2].sort());
    expect(docs.find((d) => d.uuid === old1)!.purge_after).not.toBeNull();
    const logged = await db('activity_logs')
      .where({ action: 'document.retention_move_to_recycle_bin' })
      .count({ n: '*' });
    expect(num(logged[0]!.n)).toBe(2);
    expect(
      await db('notifications').where({ user_id: fin.id, type: 'document.retention_recycled' }),
    ).toHaveLength(2);
    expect(await applyRetentionPolicies(ctx)).toBe(0); // nothing left to do

    // Turn the review policy on: only held.pdf is still live and old enough.
    const patched = await admin.patch(`/admin/retention-policies/${flag.body.id}`, { isActive: true });
    expect(patched.status).toBe(200);
    expect(patched.body.matchingDocuments).toBe(1);
    expect(await applyRetentionPolicies(ctx)).toBe(1);
    expect(await applyRetentionPolicies(ctx)).toBe(0); // flagged once
    const heldRow = await db('documents')
      .where({ uuid: held })
      .first<{ retention_flagged_at: Date | null }>();
    expect(heldRow!.retention_flagged_at).not.toBeNull();

    const list = await admin.get('/admin/retention-policies');
    expect(list.body.map((p: { name: string }) => p.name)).toEqual([
      'Finance 1 year',
      'Review everything after 300 days',
    ]);
    expect((await admin.patch('/admin/retention-policies/9999', { name: 'z' })).status).toBe(404);
  });

  it('Recycle Bin purge removes expired items and files; Temporary cleanup removes stale files', async () => {
    const fin = await actor([{ code: 'employee' }], 'FIN');
    const finRoot = await root(fin, 'FIN');
    const expired = await upload(fin, finRoot, 'expired.pdf');
    const recent = await upload(fin, finRoot, 'recent.pdf');
    const folder = await fin.post('/folders', { parentUuid: finRoot, name: 'Old stuff' });
    const inside = await upload(fin, folder.body.uuid as string, 'inside.pdf');
    for (const u of [expired, recent]) expect((await fin.del(`/documents/${u}`)).status).toBe(204);
    expect((await fin.del(`/folders/${folder.body.uuid}`)).status).toBe(204);
    const blob = (
      await db('document_versions as v')
        .join('documents as d', 'd.id', 'v.document_id')
        .where('d.uuid', expired)
        .first<{ storage_path: string }>('v.storage_path')
    ).storage_path;
    await fs.access(path.join(storageRoot, blob));
    await db('documents')
      .where({ uuid: expired })
      .update({ purge_after: new Date(Date.now() - 1000) });
    await db('folders')
      .where({ uuid: folder.body.uuid })
      .update({ deleted_at: new Date(Date.now() - 40 * 86_400_000) });

    expect(await purgeRecycleBin(ctx)).toBe(2);
    const left = await db('documents').whereIn('uuid', [expired, inside]).count({ n: '*' });
    expect(num(left[0]!.n)).toBe(0);
    expect(await db('documents').where({ uuid: recent }).first()).toBeTruthy();
    await expect(fs.access(path.join(storageRoot, blob))).rejects.toThrow();
    const purgeLog = await db('activity_logs')
      .where({ action: 'document.purged' })
      .first<{ actor_id: number | null }>('actor_id');
    expect(purgeLog!.actor_id).toBeNull();
    expect(await purgeRecycleBin(ctx)).toBe(0);

    const tmp = path.join(storageRoot, STORAGE_DIRS.uploads);
    await fs.writeFile(path.join(tmp, 'stale.part'), 'x');
    await fs.writeFile(path.join(tmp, 'live.part'), 'y');
    const old = new Date(Date.now() - TEMP_MAX_AGE_MS - 60_000);
    await fs.utimes(path.join(tmp, 'stale.part'), old, old);
    expect(await cleanTemporaryFiles(ctx)).toBe(1);
    expect((await fs.readdir(tmp)).sort()).toEqual(['live.part']);
  });
});
