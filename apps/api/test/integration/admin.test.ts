/**
 * Organisation & user administration over HTTP against MySQL 8: rank rule, last-Super-Admin
 * guard, department-manager scope, admin-created accounts, groups and role permission sets.
 */
import type { RoleCode } from '@dmcs/shared';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import type { MemoryMailer } from '../../src/lib/mailer.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { orgRouter } from '../../src/modules/org/org.routes.js';
import { loadPrincipal } from '../../src/modules/rbac/principal.js';
import { meRouter } from '../../src/modules/users/me.routes.js';
import { UsersAdminService } from '../../src/modules/users/users.admin.service.js';
import { usersAdminRouter } from '../../src/modules/users/users.admin.routes.js';
import { departmentId } from '../helpers/library.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

type Ctx = AppContext & { mailer: MemoryMailer };

describe.skipIf(!hasTestDb)('administration (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: Ctx;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.destroy();
  });
  beforeEach(async () => {
    await resetData(db);
    ctx = testContext(db);
    app = createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [
        authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }),
        meRouter(ctx),
        usersAdminRouter(ctx),
        orgRouter(ctx),
      ],
    });
  });

  /** Creates a user (with MFA enrolled, as admin roles require) and returns a bearer token. */
  async function actor(roles: { code: RoleCode; departmentCode?: string }[], departmentCode = 'FIN') {
    const secret = generateTotpSecret();
    const user = await createTestUser(db, { departmentCode, roles, mfaSecret: secret, mfaKey: ctx.mfaKey });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: user.employeeId, password: DEFAULT_PASSWORD });
    const verify = await request(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpAt(secret, timeStep()) });
    expect(verify.status).toBe(200);
    const token = verify.body.accessToken as string;
    const uuid = (await db('users').where({ id: user.id }).first<{ uuid: string }>('uuid')).uuid;
    const as = {
      get: (path: string) => request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`),
      post: (path: string, body?: object) =>
        request(app).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body),
      patch: (path: string, body: object) =>
        request(app).patch(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body),
      put: (path: string, body: object) =>
        request(app).put(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body),
      delete: (path: string) => request(app).delete(`/api/v1${path}`).set('Authorization', `Bearer ${token}`),
    };
    return { ...user, uuid, ...as };
  }

  async function plainUser(
    roles: { code: RoleCode; departmentCode?: string }[] = [{ code: 'employee' }],
    departmentCode = 'FIN',
  ) {
    const u = await createTestUser(db, { departmentCode, roles });
    return { ...u, uuid: (await db('users').where({ id: u.id }).first<{ uuid: string }>('uuid')).uuid };
  }

  const auditActions = async () =>
    (await db('activity_logs').select<{ action: string }[]>('action')).map((a) => a.action);

  describe('users', () => {
    it('creates a ready-to-use account with the password the administrator set, and sends no email', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const fin = await departmentId(db, 'FIN');
      const mailsBefore = ctx.mailer.sent.length;
      const res = await admin.post('/users', {
        employeeId: ' fin-0107 ',
        email: 'New.Person@Example.com',
        firstName: 'New',
        lastName: 'Person',
        departmentId: fin,
        roles: [{ roleCode: 'employee' }],
        password: 'quiet-harbour-lantern-58',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        employeeId: 'FIN-0107',
        email: 'new.person@example.com',
        status: 'active',
        department: { code: 'FIN' },
        roles: [{ code: 'employee', departmentId: null }],
      });
      expect(ctx.mailer.sent.length).toBe(mailsBefore);
      expect(await auditActions()).toContain('user.created');
      const created = await db('activity_logs')
        .where({ action: 'user.created' })
        .orderBy('id', 'desc')
        .first();
      expect(JSON.stringify(created)).not.toContain('quiet-harbour');

      // They sign in straight away and must choose their own password first (the default).
      const login = await request(app)
        .post('/api/v1/auth/login')
        .send({ employeeId: 'FIN-0107', password: 'quiet-harbour-lantern-58' });
      expect(login.status).toBe(200);
      expect(login.body.user.restrictions).toEqual(['password_change']);
    });

    it('can skip the first-sign-in password change, and refuses weak passwords', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const base = {
        employeeId: 'OPS-0001',
        email: 'kojo@example.com',
        firstName: 'Kojo',
        lastName: 'Mensah',
      };
      const weak = await admin.post('/users', { ...base, password: 'password123' });
      expect(weak.status).toBe(400);
      expect(weak.body.error.code).toBe('WEAK_PASSWORD');
      expect((await admin.post('/users', { ...base, password: 'Kojo-Mensah-2026-x' })).body.error.code).toBe(
        'WEAK_PASSWORD',
      );
      expect((await admin.post('/users', base)).status).toBe(400); // a password is required
      const ok = await admin.post('/users', {
        ...base,
        password: 'amber-river-copper-71',
        mustChangePassword: false,
      });
      expect(ok.status).toBe(201);
      const login = await request(app)
        .post('/api/v1/auth/login')
        .send({ employeeId: 'ops-0001', password: 'amber-river-copper-71' });
      expect(login.body.user.restrictions).toEqual([]);
    });

    it('sets a password directly: activates accounts without one, signs out, kills old links', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const pending = await createTestUser(db, { email: 'waiting@example.com', status: 'pending' });
      const pendingUuid = (await db('users').where({ id: pending.id }).first<{ uuid: string }>('uuid')).uuid;
      await db('password_resets').insert({
        user_id: pending.id,
        token_hash: 'a'.repeat(64),
        expires_at: new Date(Date.now() + 3_600_000),
      });
      const res = await admin.post(`/users/${pendingUuid}/password`, {
        password: 'silver-meadow-falcon-36',
        mustChangePassword: true,
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('active');
      expect(await db('password_resets').where({ user_id: pending.id }).whereNull('used_at')).toHaveLength(0);
      expect(await auditActions()).toContain('user.password_set');
      const login = await request(app)
        .post('/api/v1/auth/login')
        .send({ employeeId: pending.employeeId, password: 'silver-meadow-falcon-36' });
      expect(login.body.user.restrictions).toEqual(['password_change']);

      // Existing sessions of an active user end when an administrator sets a new password.
      const target = await actor([{ code: 'employee' }]);
      expect((await target.get('/me')).status).toBe(200);
      expect(
        (await admin.post(`/users/${target.uuid}/password`, { password: 'copper-lantern-river-90' })).status,
      ).toBe(200);
      expect((await target.get('/me')).status).toBe(401);
      expect(
        (await admin.post(`/users/${target.uuid}/password`, { password: 'short' })).body.error.code,
      ).toBe('WEAK_PASSWORD');
      // Only user administrators may do this.
      const employee = await actor([{ code: 'employee' }]);
      expect(
        (await employee.post(`/users/${target.uuid}/password`, { password: 'copper-lantern-river-91' }))
          .status,
      ).toBe(403);
    });

    it('rejects duplicates and non-admins', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const employee = await actor([{ code: 'employee' }]);
      const body = {
        employeeId: 'NEW-1',
        email: employee.email,
        firstName: 'A',
        lastName: 'B',
        password: 'granite-orchard-signal-44',
      };
      expect((await admin.post('/users', body)).body.error.code).toBe('EMAIL_TAKEN');
      const sameId = { ...body, employeeId: employee.employeeId.toLowerCase(), email: 'fresh@example.com' };
      expect((await admin.post('/users', sameId)).body.error.code).toBe('EMPLOYEE_ID_TAKEN');
      expect(
        (await admin.post('/users', { ...body, employeeId: 'bad id!', email: 'f2@example.com' })).status,
      ).toBe(400);
      const other = await actor([{ code: 'employee' }]);
      expect(
        (await admin.patch(`/users/${other.uuid}`, { employeeId: employee.employeeId })).body.error.code,
      ).toBe('EMPLOYEE_ID_TAKEN');
      expect((await employee.post('/users', { ...body, email: 'x@example.com' })).status).toBe(403);
      expect((await employee.get(`/users/${admin.uuid}`)).status).toBe(403);
    });

    it('enforces the rank rule when assigning roles', async () => {
      const companyAdmin = await actor([{ code: 'company_admin' }]);
      const target = await plainUser();
      // Company Admin (80) may grant Dept Head (60) but not Company Admin (80) or Super Admin (100).
      const ok = await companyAdmin.put(`/users/${target.uuid}/roles`, {
        roles: [{ roleCode: 'dept_head', departmentId: await departmentId(db, 'FIN') }],
      });
      expect(ok.status).toBe(200);
      expect(ok.body.roles).toEqual([
        { code: 'dept_head', name: 'Department Head', departmentId: await departmentId(db, 'FIN') },
      ]);
      for (const roleCode of ['company_admin', 'super_admin'] as const) {
        const res = await companyAdmin.put(`/users/${target.uuid}/roles`, { roles: [{ roleCode }] });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('RANK_TOO_LOW');
      }
      // …and may not manage a peer at all.
      const peer = await plainUser([{ code: 'company_admin' }]);
      expect((await companyAdmin.patch(`/users/${peer.uuid}`, { firstName: 'X' })).body.error.code).toBe(
        'RANK_TOO_LOW',
      );
      expect(await auditActions()).toContain('user.roles_changed');
    });

    it('never removes or deactivates the last active Super Administrator', async () => {
      const superAdmin = await actor([{ code: 'super_admin' }]);
      const other = await plainUser([{ code: 'super_admin' }]);
      // With two active Super Admins, one may demote the other.
      expect(
        (await superAdmin.put(`/users/${other.uuid}/roles`, { roles: [{ roleCode: 'employee' }] })).status,
      ).toBe(200);
      // Nobody manages their own account through the admin API.
      expect((await superAdmin.post(`/users/${superAdmin.uuid}/deactivate`)).status).toBe(403);

      // Defence in depth: with `other` the only active Super Admin, the service refuses to remove it.
      await db('user_roles').insert({
        user_id: other.id,
        role_id: (await db('roles').where({ code: 'super_admin' }).first<{ id: number }>('id')).id,
      });
      await db('users').where({ id: superAdmin.id }).update({ status: 'deactivated' });
      const principal = { ...(await loadPrincipal(db, superAdmin.id)), active: true };
      const service = new UsersAdminService(ctx);
      const meta = { ip: null, userAgent: null };
      await expect(service.deactivate(principal, other.uuid, meta)).rejects.toMatchObject({
        code: 'LAST_SUPER_ADMIN',
      });
      await expect(service.setRoles(principal, other.uuid, [], meta)).rejects.toMatchObject({
        code: 'LAST_SUPER_ADMIN',
      });
    });

    it('deactivation revokes sessions; activation and unlock restore access', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const employee = await actor([{ code: 'employee' }]);
      expect((await employee.get('/me')).status).toBe(200);
      const off = await admin.post(`/users/${employee.uuid}/deactivate`);
      expect(off.body.status).toBe('deactivated');
      expect((await employee.get('/me')).status).toBe(401);
      expect((await admin.post(`/users/${employee.uuid}/activate`)).body.status).toBe('active');

      await db('users')
        .where({ id: employee.id })
        .update({ failed_login_count: 9, locked_until: new Date(Date.now() + 3_600_000) });
      expect((await admin.get(`/users/${employee.uuid}`)).body.lockedUntil).not.toBeNull();
      expect((await admin.post(`/users/${employee.uuid}/unlock`)).body.lockedUntil).toBeNull();
    });

    it('resets MFA and sends password links', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const res = await admin.post(`/users/${head.uuid}/reset-mfa`);
      expect(res.body.mfaEnabled).toBe(false);
      expect(await db('mfa_recovery_codes').where({ user_id: head.id }).first()).toBeUndefined();
      expect((await head.get('/me')).status).toBe(401); // sessions revoked
      expect((await admin.post(`/users/${head.uuid}/reset-password`)).status).toBe(204);
      expect(ctx.mailer.sent.at(-1)!.subject).toMatch(/reset your password/);
    });

    it('gives everyone a directory but only admins the full records', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const employee = await actor([{ code: 'employee' }]);
      await db('users').insert({
        uuid: '00000000-0000-4000-8000-0000000000aa',
        employee_id: 'GONE-1',
        email: 'gone@example.com',
        password_hash: 'x',
        first_name: 'Gone',
        last_name: 'User',
        status: 'deactivated',
      });
      const dir = await employee.get('/users?q=gone');
      expect(dir.body.total).toBe(0); // deactivated users are hidden from the directory
      const listed = await employee.get('/users');
      expect(listed.body.data[0]).not.toHaveProperty('status');
      const full = await admin.get('/users?q=gone');
      expect(full.body.data).toEqual([
        expect.objectContaining({ email: 'gone@example.com', status: 'deactivated' }),
      ]);
      // LIKE wildcards in the search are literal.
      expect((await admin.get('/users?q=%25')).body.total).toBe(0);
    });
  });

  describe('departments', () => {
    it('creates a department with its storage folder and head', async () => {
      const admin = await actor([{ code: 'company_admin' }]);
      const head = await plainUser([{ code: 'employee' }], 'OPS');
      const res = await admin.post('/departments', { code: 'legal', name: 'Legal', headUserUuid: head.uuid });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ code: 'LEGAL', name: 'Legal', head: { uuid: head.uuid } });
      const roles = await db('user_roles as ur')
        .join('roles as r', 'r.id', 'ur.role_id')
        .where('ur.user_id', head.id)
        .pluck('r.code');
      expect(roles).toContain('dept_head');
      expect((await admin.post('/departments', { code: 'COMPANY', name: 'Company stuff' })).status).toBe(400);
      expect((await admin.post('/departments', { code: 'LEGAL', name: 'Other' })).body.error.code).toBe(
        'DEPARTMENT_EXISTS',
      );
      expect(await auditActions()).toContain('department.created');
    });

    it('lets a department head manage members of their own department only', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const fin = await departmentId(db, 'FIN');
      const hr = await departmentId(db, 'HR');
      const newcomer = await plainUser([], 'FIN');
      await db('users').where({ id: newcomer.id }).update({ department_id: null });

      const added = await head.post(`/departments/${fin}/members`, {
        userUuid: newcomer.uuid,
        roleCode: 'viewer',
      });
      expect(added.status).toBe(200);
      expect(added.body.data.map((m: { uuid: string }) => m.uuid)).toContain(newcomer.uuid);

      // Another department, or a member of another department, is out of reach.
      expect((await head.get(`/departments/${hr}/members`)).status).toBe(403);
      const hrUser = await plainUser([{ code: 'employee' }], 'HR');
      expect(
        (await head.post(`/departments/${fin}/members`, { userUuid: hrUser.uuid })).body.error.code,
      ).toBe('MEMBER_OF_OTHER_DEPARTMENT');
      // Peers or seniors can't be removed by a head.
      const otherHead = await plainUser([{ code: 'dept_head', departmentCode: 'FIN' }], 'FIN');
      expect((await head.delete(`/departments/${fin}/members/${otherHead.uuid}`)).body.error.code).toBe(
        'RANK_TOO_LOW',
      );
      // A department head can't hand out roles above Employee through membership.
      expect(
        (await head.post(`/departments/${fin}/members`, { userUuid: newcomer.uuid, roleCode: 'dept_admin' }))
          .status,
      ).toBe(400);

      const removed = await head.delete(`/departments/${fin}/members/${newcomer.uuid}`);
      expect(removed.body.data.map((m: { uuid: string }) => m.uuid)).not.toContain(newcomer.uuid);
      expect(await auditActions()).toEqual(
        expect.arrayContaining(['department.member_added', 'department.member_removed']),
      );
    });

    it('lists departments for everyone, edits only for department administrators', async () => {
      const employee = await actor([{ code: 'employee' }]);
      const list = await employee.get('/departments');
      expect(list.body.data.map((d: { code: string }) => d.code)).toEqual(
        expect.arrayContaining(['FIN', 'HR']),
      );
      const fin = await departmentId(db, 'FIN');
      expect((await employee.patch(`/departments/${fin}`, { name: 'Money' })).status).toBe(403);
    });
  });

  describe('groups', () => {
    it('lets managers create department groups and administrators company groups', async () => {
      const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
      const admin = await actor([{ code: 'company_admin' }]);
      const fin = await departmentId(db, 'FIN');
      const member = await plainUser();

      const g = await head.post('/groups', { name: 'Budget reviewers', departmentId: fin });
      expect(g.status).toBe(201);
      expect((await head.post('/groups', { name: 'Everyone' })).status).toBe(403); // company-wide
      expect((await admin.post('/groups', { name: 'Everyone' })).status).toBe(201);

      const withMember = await head.post(`/groups/${g.body.id}/members`, { userUuid: member.uuid });
      expect(withMember.body.members).toEqual([expect.objectContaining({ uuid: member.uuid })]);
      // Adding twice is harmless.
      expect(
        (await head.post(`/groups/${g.body.id}/members`, { userUuid: member.uuid })).body.memberCount,
      ).toBe(1);

      expect((await head.delete(`/groups/${g.body.id}/members/${member.uuid}`)).body.memberCount).toBe(0);
      expect((await head.delete(`/groups/${g.body.id}`)).status).toBe(204);
    });
  });

  describe('roles', () => {
    it('shows the permission matrix and lets only Super Admins edit it', async () => {
      const superAdmin = await actor([{ code: 'super_admin' }]);
      const companyAdmin = await actor([{ code: 'company_admin' }]);
      const roles = await companyAdmin.get('/roles');
      expect(roles.body.data.find((r: { code: string }) => r.code === 'viewer').permissions).toEqual({
        'document.view': 'department',
      });

      const body = { permissions: { 'document.view': 'department', 'document.download': 'department' } };
      expect((await companyAdmin.put('/roles/viewer/permissions', body)).status).toBe(403);
      const res = await superAdmin.put('/roles/viewer/permissions', body);
      expect(res.body.permissions).toEqual(body.permissions);
      expect((await superAdmin.put('/roles/super_admin/permissions', body)).body.error.code).toBe(
        'ROLE_LOCKED',
      );
      expect((await superAdmin.put('/roles/viewer/permissions', { permissions: {} })).body.error.code).toBe(
        'ROLE_EMPTY',
      );
      expect(await auditActions()).toContain('role.permissions_changed');
    });
  });
});
