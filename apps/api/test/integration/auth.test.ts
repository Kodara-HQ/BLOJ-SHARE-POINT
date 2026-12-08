/**
 * End-to-end authentication flows over HTTP against MySQL 8 (skipped without TEST_DATABASE_URL).
 */
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import type { MemoryMailer } from '../../src/lib/mailer.js';
import { authRouter, type AuthRouterOptions } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { meRouter } from '../../src/modules/users/me.routes.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

type Ctx = AppContext & { mailer: MemoryMailer };

function buildApp(ctx: Ctx, opts: AuthRouterOptions = { loginPerMinute: 1000, resetPer15Minutes: 1000 }) {
  return createApp({
    env: ctx.env,
    logger: pino({ level: 'silent' }),
    version: 'test',
    readinessChecks: {},
    routers: [authRouter(ctx, opts), meRouter(ctx)],
  });
}

/** Parses Set-Cookie headers into name -> { value, attributes }. */
function cookies(res: request.Response): Record<string, { value: string; attrs: string }> {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const out: Record<string, { value: string; attrs: string }> = {};
  for (const c of raw ?? []) {
    const [pair, ...attrs] = c.split(';');
    const [name, ...v] = pair!.split('=');
    out[name!.trim()] = { value: v.join('='), attrs: attrs.join(';').toLowerCase() };
  }
  return out;
}

interface Session {
  accessToken: string;
  refresh: string;
  csrf: string;
  body: Record<string, unknown> & { user: { restrictions: string[] } };
}

function sessionFrom(res: request.Response): Session {
  const c = cookies(res);
  return {
    accessToken: res.body.accessToken,
    refresh: c.dmcs_rt!.value,
    csrf: c.dmcs_csrf!.value,
    body: res.body,
  };
}

const cookieHeader = (s: Pick<Session, 'refresh' | 'csrf'>) => `dmcs_rt=${s.refresh}; dmcs_csrf=${s.csrf}`;

describe.skipIf(!hasTestDb)('authentication (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: Ctx;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.destroy();
  });
  beforeEach(async () => {
    await resetData(db);
    ctx = testContext(db);
    app = buildApp(ctx);
  });

  /**
   * Signs in as the person with this email, using their Employee ID (the sign-in name). An email
   * nobody has is sent as typed, i.e. as an unknown Employee ID.
   */
  async function login(email: string, password = DEFAULT_PASSWORD) {
    const row = await db('users')
      .where({ email: email.trim().toLowerCase() })
      .first<{ employee_id: string } | undefined>('employee_id');
    return request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: row?.employee_id ?? email, password });
  }

  async function loginSession(email: string, password = DEFAULT_PASSWORD): Promise<Session> {
    const res = await login(email, password);
    expect(res.status).toBe(200);
    return sessionFrom(res);
  }

  const refresh = (s: Pick<Session, 'refresh' | 'csrf'>) =>
    request(app).post('/api/v1/auth/refresh').set('Cookie', cookieHeader(s)).set('X-CSRF-Token', s.csrf);

  const me = (token: string) => request(app).get('/api/v1/me').set('Authorization', `Bearer ${token}`);

  // ---------------------------------------------------------------------------
  describe('login', () => {
    it('signs in with valid credentials and sets hardened cookies', async () => {
      const user = await createTestUser(db, {
        email: 'ama@example.com',
        employeeId: 'FIN-0042',
        departmentCode: 'FIN',
      });
      // The Employee ID is matched without regard to case or surrounding spaces.
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ employeeId: ' fin-0042 ', password: DEFAULT_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toMatch(/^ey/);
      expect(res.body.expiresIn).toBe(900);
      expect(res.body.user).toMatchObject({
        email: 'ama@example.com',
        employeeId: 'FIN-0042',
        department: { code: 'FIN' },
        roles: [{ code: 'employee' }],
        restrictions: [],
        mfaEnabled: false,
      });
      expect(res.body.user.permissions['document.edit']).toBe('department');
      expect(res.body).not.toHaveProperty('refreshToken');

      const c = cookies(res);
      expect(c.dmcs_rt!.attrs).toContain('httponly');
      expect(c.dmcs_rt!.attrs).toContain('samesite=strict');
      expect(c.dmcs_rt!.attrs).toContain('path=/api/v1/auth');
      expect(c.dmcs_csrf!.attrs).not.toContain('httponly');

      const history = await db('login_history').where({ user_id: user.id });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ success: 1, identifier_attempted: 'FIN-0042' });
      expect(await db('activity_logs').where({ action: 'auth.login', actor_id: user.id })).toHaveLength(1);
      const session = await db('sessions').where({ user_id: user.id }).first();
      expect(session.refresh_token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(session.refresh_token_hash).not.toBe(c.dmcs_rt!.value);
    });

    it('returns the same error for an unknown Employee ID and a wrong password', async () => {
      await createTestUser(db, { email: 'kofi@example.com' });
      const wrong = await login('kofi@example.com', 'not-the-password-123');
      const unknown = await login('nobody@example.com', 'not-the-password-123');
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(unknown.body.error.code).toBe(wrong.body.error.code);
      expect(unknown.body.error.message).toBe(wrong.body.error.message);
      const rows = await db('login_history').orderBy('id');
      expect(rows.map((r) => r.failure_reason)).toEqual(['bad_password', 'unknown_user']);
      expect(rows[1].identifier_attempted).toBe('NOBODY@EXAMPLE.COM');

      // Email addresses are not sign-in names.
      const byEmail = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'kofi@example.com', password: DEFAULT_PASSWORD });
      expect(byEmail.status).toBe(400);
    });

    it('locks the account after 5 failures, then unlocks after the lockout period', async () => {
      const user = await createTestUser(db, { email: 'esi@example.com' });
      for (let i = 0; i < 5; i++)
        expect((await login('esi@example.com', 'wrong-password-xyz')).status).toBe(401);

      const locked = await login('esi@example.com'); // even the correct password is refused while locked
      expect(locked.status).toBe(423);
      expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(locked.body.error.details.retryAfterSeconds).toBeGreaterThan(14 * 60);
      expect(await db('activity_logs').where({ action: 'auth.account_locked' })).toHaveLength(1);

      await db('users')
        .where({ id: user.id })
        .update({ locked_until: new Date(Date.now() - 1000) });
      expect((await login('esi@example.com')).status).toBe(200);
      expect((await db('users').where({ id: user.id }).first()).failed_login_count).toBe(0);
    });

    it('doubles the lockout on repeated lockouts', async () => {
      const user = await createTestUser(db, { email: 'yaw@example.com' });
      await db('users').where({ id: user.id }).update({ failed_login_count: 9 });
      await login('yaw@example.com', 'wrong-password-xyz');
      const row = await db('users').where({ id: user.id }).first();
      const minutes = (row.locked_until.getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(29);
      expect(minutes).toBeLessThanOrEqual(30.05); // DATETIME has whole-second precision (MySQL rounds)
    });

    it('only reveals a disabled account after the correct password', async () => {
      await createTestUser(db, { email: 'off@example.com', status: 'deactivated' });
      expect((await login('off@example.com', 'wrong-password-xyz')).body.error.code).toBe(
        'INVALID_CREDENTIALS',
      );
      const res = await login('off@example.com');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
    });

    it('validates input', async () => {
      const res = await request(app).post('/api/v1/auth/login').send({ employeeId: '', password: '' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rate-limits login attempts per IP', async () => {
      const limited = buildApp(ctx, { loginPerMinute: 3 });
      for (let i = 0; i < 3; i++) {
        await request(limited)
          .post('/api/v1/auth/login')
          .send({ employeeId: 'X-1', password: 'wrong-password' });
      }
      const res = await request(limited)
        .post('/api/v1/auth/login')
        .send({ employeeId: 'X-1', password: 'wrong-password' });
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
    });
  });

  // ---------------------------------------------------------------------------
  describe('access tokens', () => {
    it('protects /me', async () => {
      await createTestUser(db, { email: 'abena@example.com' });
      expect((await request(app).get('/api/v1/me')).status).toBe(401);
      expect((await me('garbage.token.value')).body.error.code).toBe('UNAUTHENTICATED');
      const s = await loginSession('abena@example.com');
      const res = await me(s.accessToken);
      expect(res.status).toBe(200);
      expect(res.body.email).toBe('abena@example.com');
    });

    it('stops working immediately when the user is deactivated', async () => {
      const user = await createTestUser(db, { email: 'kwesi@example.com' });
      const s = await loginSession('kwesi@example.com');
      await db('users').where({ id: user.id }).update({ status: 'deactivated' });
      const res = await me(s.accessToken);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
      expect((await refresh(s)).status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  describe('refresh tokens', () => {
    it('rotates the refresh token and keeps the session family', async () => {
      await createTestUser(db, { email: 'adjoa@example.com' });
      const s1 = await loginSession('adjoa@example.com');
      const res = await refresh(s1);
      expect(res.status).toBe(200);
      const s2 = sessionFrom(res);
      expect(s2.refresh).not.toBe(s1.refresh);
      expect((await me(s2.accessToken)).status).toBe(200);
      // The older access token stays valid until it expires: same session family.
      expect((await me(s1.accessToken)).status).toBe(200);
      const rows = await db('sessions').orderBy('id');
      expect(rows).toHaveLength(2);
      expect(rows[0].family_id).toBe(rows[1].family_id);
      expect(rows[0].revoke_reason).toBe('rotated');
    });

    it('treats a re-used token within the grace window as a harmless race', async () => {
      await createTestUser(db, { email: 'efua@example.com' });
      const s1 = await loginSession('efua@example.com');
      const s2 = sessionFrom(await refresh(s1));
      const race = await refresh(s1);
      expect(race.status).toBe(401);
      expect(race.body.error.code).toBe('REFRESH_SUPERSEDED');
      expect(race.headers['set-cookie']).toBeUndefined(); // must not clear the newer cookie
      expect((await refresh(s2)).status).toBe(200);
    });

    it('revokes the whole session family when an old token is replayed later (theft detection)', async () => {
      await createTestUser(db, { email: 'kojo@example.com' });
      const s1 = await loginSession('kojo@example.com');
      const s2 = sessionFrom(await refresh(s1));
      await db('sessions')
        .where({ revoke_reason: 'rotated' })
        .update({ revoked_at: new Date(Date.now() - 120_000) });

      const replay = await refresh(s1);
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('SESSION_REVOKED');
      expect((await refresh(s2)).status).toBe(401);
      expect((await me(s2.accessToken)).body.error.code).toBe('SESSION_REVOKED');
      expect(await db('activity_logs').where({ action: 'auth.refresh_token_reuse' })).toHaveLength(1);
    });

    it('requires the CSRF header', async () => {
      await createTestUser(db, { email: 'akua@example.com' });
      const s = await loginSession('akua@example.com');
      const noHeader = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookieHeader(s));
      expect(noHeader.status).toBe(403);
      expect(noHeader.body.error.code).toBe('CSRF_FAILED');
      const wrong = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookieHeader(s))
        .set('X-CSRF-Token', 'nope');
      expect(wrong.status).toBe(403);
    });

    it('expires idle sessions', async () => {
      await createTestUser(db, { email: 'idle@example.com' });
      const s = await loginSession('idle@example.com');
      await db('sessions').update({ last_used_at: new Date(Date.now() - 13 * 3600_000) });
      const res = await refresh(s);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('SESSION_EXPIRED');
    });
  });

  // ---------------------------------------------------------------------------
  describe('logout & sessions', () => {
    it('logout ends the session for both tokens', async () => {
      await createTestUser(db, { email: 'mensah@example.com' });
      const s = await loginSession('mensah@example.com');
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader(s))
        .set('X-CSRF-Token', s.csrf);
      expect(res.status).toBe(204);
      expect(cookies(res).dmcs_rt!.attrs).toMatch(/expires=thu, 01 jan 1970/);
      expect((await me(s.accessToken)).status).toBe(401);
      expect((await refresh(s)).status).toBe(401);
    });

    it('lists sessions, revokes one, and signs out everywhere', async () => {
      await createTestUser(db, { email: 'multi@example.com' });
      const laptop = await loginSession('multi@example.com');
      const phone = await loginSession('multi@example.com');

      const list = await request(app)
        .get('/api/v1/auth/sessions')
        .set('Authorization', `Bearer ${laptop.accessToken}`);
      expect(list.body.data).toHaveLength(2);
      expect(list.body.data.filter((x: { current: boolean }) => x.current)).toHaveLength(1);
      const phoneId = list.body.data.find((x: { current: boolean }) => !x.current).id;

      const del = await request(app)
        .delete(`/api/v1/auth/sessions/${phoneId}`)
        .set('Authorization', `Bearer ${laptop.accessToken}`);
      expect(del.status).toBe(204);
      expect((await me(phone.accessToken)).status).toBe(401);
      expect((await me(laptop.accessToken)).status).toBe(200);

      const all = await request(app)
        .post('/api/v1/auth/logout-all')
        .set('Authorization', `Bearer ${laptop.accessToken}`);
      expect(all.status).toBe(204);
      expect((await me(laptop.accessToken)).status).toBe(401);
    });

    it('cannot revoke another user’s session', async () => {
      await createTestUser(db, { email: 'a@example.com' });
      await createTestUser(db, { email: 'b@example.com' });
      const a = await loginSession('a@example.com');
      await loginSession('b@example.com');
      const bFamily = (
        await db('sessions')
          .join('users', 'users.id', 'sessions.user_id')
          .where('users.email', 'b@example.com')
          .first('family_id')
      ).family_id;
      const res = await request(app)
        .delete(`/api/v1/auth/sessions/${bFamily}`)
        .set('Authorization', `Bearer ${a.accessToken}`);
      expect(res.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  describe('forced password change', () => {
    it('restricts the session until the password is changed', async () => {
      await createTestUser(db, {
        email: 'new@example.com',
        mustChangePassword: true,
        firstName: 'Nana',
        lastName: 'Asante',
      });
      const other = await loginSession('new@example.com');
      const s = await loginSession('new@example.com');
      expect(s.body.user.restrictions).toEqual(['password_change']);

      expect((await me(s.accessToken)).status).toBe(200);
      const blocked = await request(app)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.accessToken}`)
        .send({ jobTitle: 'Clerk' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error).toMatchObject({
        code: 'ACTION_REQUIRED',
        details: { restrictions: ['password_change'] },
      });

      const change = (currentPassword: string, newPassword: string) =>
        request(app)
          .post('/api/v1/auth/password/change')
          .set('Authorization', `Bearer ${s.accessToken}`)
          .send({ currentPassword, newPassword });

      expect((await change('wrong-current-pass', 'violet-tractor-umbrella-99')).body.error.code).toBe(
        'INVALID_CURRENT_PASSWORD',
      );
      const weak = await change(DEFAULT_PASSWORD, 'Asante-is-my-name-2027');
      expect(weak.body.error.code).toBe('WEAK_PASSWORD');
      expect((await change(DEFAULT_PASSWORD, 'granite-orchard-lantern-58')).status).toBe(204);

      const refreshed = await refresh(s);
      expect(refreshed.body.user.restrictions).toEqual([]);
      expect((await me(other.accessToken)).status).toBe(401); // other devices signed out
      expect((await login('new@example.com', 'granite-orchard-lantern-58')).status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  describe('two-step verification', () => {
    it('forces admins to enrol, then requires a code at every sign-in', async () => {
      await createTestUser(db, { email: 'admin@example.com', roles: [{ code: 'company_admin' }] });
      const s = await loginSession('admin@example.com');
      expect(s.body.user.restrictions).toEqual(['mfa_setup']);
      const auth = { Authorization: `Bearer ${s.accessToken}` };

      const setup = await request(app).post('/api/v1/auth/mfa/setup').set(auth);
      expect(setup.status).toBe(200);
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(setup.body.qrSvg).toMatch(/^<svg/);
      const secret: string = setup.body.secret;
      const stored = await db('users').where({ email: 'admin@example.com' }).first();
      expect(stored.mfa_pending_secret_enc.toString('utf8')).not.toContain(secret); // encrypted at rest

      expect(
        (await request(app).post('/api/v1/auth/mfa/confirm').set(auth).send({ code: '000000' })).body.error
          .code,
      ).toBe('INVALID_MFA_CODE');
      const enrolmentCode = totpAt(secret, timeStep());
      const confirm = await request(app)
        .post('/api/v1/auth/mfa/confirm')
        .set(auth)
        .send({ code: enrolmentCode });
      expect(confirm.status).toBe(200);
      const recoveryCodes: string[] = confirm.body.recoveryCodes;
      expect(recoveryCodes).toHaveLength(10);
      expect(recoveryCodes[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect((await refresh(s)).body.user).toMatchObject({ restrictions: [], mfaEnabled: true });

      // Next sign-in needs a code. The code used at enrolment cannot be replayed.
      const first = await login('admin@example.com');
      expect(first.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
      expect(first.headers['set-cookie']).toBeUndefined();
      const verify = (body: object) =>
        request(app)
          .post('/api/v1/auth/mfa/verify')
          .send({ mfaToken: first.body.mfaToken, ...body });
      expect((await verify({ code: enrolmentCode })).body.error?.code).toBe('INVALID_MFA_CODE');

      // Recovery codes work exactly once, in any format the user types.
      const ok = await verify({ recoveryCode: recoveryCodes[0]!.toLowerCase().replace('-', ' ') });
      expect(ok.status).toBe(200);
      expect(ok.body.user.email).toBe('admin@example.com');
      expect((await verify({ recoveryCode: recoveryCodes[0] })).status).toBe(401);

      const status = await request(app)
        .get('/api/v1/auth/mfa')
        .set('Authorization', `Bearer ${ok.body.accessToken}`);
      expect(status.body).toEqual({ enabled: true, recoveryCodesRemaining: 9 });

      // Admin roles cannot switch MFA off.
      const disable = await request(app)
        .delete('/api/v1/auth/mfa')
        .set('Authorization', `Bearer ${ok.body.accessToken}`)
        .send({ password: DEFAULT_PASSWORD, code: '123456' });
      expect(disable.body.error.code).toBe('MFA_REQUIRED_BY_POLICY');
    });

    it('accepts a fresh TOTP code at sign-in and counts wrong codes towards lockout', async () => {
      const secret = generateTotpSecret();
      const user = await createTestUser(db, {
        email: 'totp@example.com',
        mfaSecret: secret,
        mfaKey: ctx.mfaKey,
      });
      const challenge = (await login('totp@example.com')).body.mfaToken;
      const verify = (code: string) =>
        request(app).post('/api/v1/auth/mfa/verify').send({ mfaToken: challenge, code });

      expect((await verify('000000')).status).toBe(401);
      expect((await db('users').where({ id: user.id }).first()).failed_login_count).toBe(1);
      const ok = await verify(totpAt(secret, timeStep()));
      expect(ok.status).toBe(200);
      expect((await db('login_history').where({ user_id: user.id, success: 1 }).first()).mfa_used).toBe(1);
    });

    it('lets employees turn MFA off with password and code', async () => {
      const secret = generateTotpSecret();
      await createTestUser(db, { email: 'emp@example.com', mfaSecret: secret, mfaKey: ctx.mfaKey });
      const challenge = (await login('emp@example.com')).body.mfaToken;
      const step = timeStep();
      const s = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({ mfaToken: challenge, code: totpAt(secret, step - 1) });
      const res = await request(app)
        .delete('/api/v1/auth/mfa')
        .set('Authorization', `Bearer ${s.body.accessToken}`)
        .send({ password: DEFAULT_PASSWORD, code: totpAt(secret, step) });
      expect(res.status).toBe(204);
      expect((await login('emp@example.com')).body.accessToken).toBeDefined();
    });

    it('rejects an expired or forged MFA challenge', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({ mfaToken: 'eyJhbGciOiJIUzI1NiJ9.e30.x', code: '123456' });
      expect(res.body.error.code).toBe('MFA_CHALLENGE_EXPIRED');
    });
  });

  // ---------------------------------------------------------------------------
  describe('password reset', () => {
    it('emails a single-use link and resets the password', async () => {
      await createTestUser(db, { email: 'reset@example.com' });
      const old = await loginSession('reset@example.com');

      const unknown = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ email: 'ghost@example.com' });
      expect(unknown.status).toBe(202);
      expect(ctx.mailer.sent).toHaveLength(0);

      const res = await request(app)
        .post('/api/v1/auth/password/forgot')
        .send({ email: 'reset@example.com' });
      expect(res.status).toBe(202);
      expect(res.body.message).toBe(unknown.body.message);
      expect(ctx.mailer.sent).toHaveLength(1);
      const token = ctx.mailer.sent[0]!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
      expect((await db('password_resets').first()).token_hash).not.toBe(token);

      const reset = (newPassword: string) =>
        request(app).post('/api/v1/auth/password/reset').send({ token, newPassword });
      expect((await reset('short')).body.error.code).toBe('WEAK_PASSWORD');
      expect((await reset('copper-meadow-whistle-73')).status).toBe(204);
      expect((await reset('another-strong-phrase-11')).body.error.code).toBe('INVALID_RESET_TOKEN');

      expect((await me(old.accessToken)).status).toBe(401);
      expect((await login('reset@example.com')).status).toBe(401);
      expect((await login('reset@example.com', 'copper-meadow-whistle-73')).status).toBe(200);
    });

    it('activates an invited (pending) user', async () => {
      await createTestUser(db, { email: 'invitee@example.com', status: 'pending' });
      expect((await login('invitee@example.com')).body.error.code).toBe('ACCOUNT_DISABLED');
      await request(app).post('/api/v1/auth/password/forgot').send({ email: 'invitee@example.com' });
      const token = ctx.mailer.sent[0]!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
      await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token, newPassword: 'copper-meadow-whistle-73' });
      expect((await login('invitee@example.com', 'copper-meadow-whistle-73')).status).toBe(200);
    });

    it('rejects expired tokens', async () => {
      await createTestUser(db, { email: 'late@example.com' });
      await request(app).post('/api/v1/auth/password/forgot').send({ email: 'late@example.com' });
      const token = ctx.mailer.sent[0]!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
      await db('password_resets').update({ expires_at: new Date(Date.now() - 1000) });
      const res = await request(app)
        .post('/api/v1/auth/password/reset')
        .send({ token, newPassword: 'copper-meadow-whistle-73' });
      expect(res.body.error.code).toBe('INVALID_RESET_TOKEN');
    });
  });

  // ---------------------------------------------------------------------------
  describe('profile', () => {
    it('updates own profile fields only', async () => {
      await createTestUser(db, { email: 'prof@example.com' });
      const s = await loginSession('prof@example.com');
      const res = await request(app)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.accessToken}`)
        .send({ firstName: 'Akosua', jobTitle: 'Accountant', phone: '+233 20 123 4567' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        firstName: 'Akosua',
        jobTitle: 'Accountant',
        phone: '+233 20 123 4567',
      });
      const escalate = await request(app)
        .patch('/api/v1/me')
        .set('Authorization', `Bearer ${s.accessToken}`)
        .send({ email: 'x@example.com' });
      expect(escalate.status).toBe(400);
      const history = await request(app)
        .get('/api/v1/me/login-history')
        .set('Authorization', `Bearer ${s.accessToken}`);
      expect(history.body.data[0]).toMatchObject({ success: true });
    });
  });
});
