import { normalizeEmployeeId } from '@dmcs/shared';
import { randomInt, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import type { Knex } from 'knex';
import QRCode from 'qrcode';
import type { AppContext } from '../../context.js';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from '../../lib/crypto.js';
import { AppError, badRequest } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import {
  buildMe,
  findUserByEmail,
  findUserByEmployeeId,
  findUserById,
  findUserByUuid,
  getUserRoles,
  type MeDto,
  type UserRow,
} from '../users/users.repo.js';
import { hashPassword, passwordPolicyErrors, verifyAgainstDummy, verifyPassword } from './passwords.js';
import type { Restriction } from './tokens.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

/** A rotated refresh token re-used within this window is treated as a benign multi-tab race. */
export const REFRESH_RACE_GRACE_MS = 30_000;
export const PASSWORD_RESET_TTL_MS = 30 * 60_000;
export const INVITE_TTL_MS = 72 * 3_600_000;
const MAX_LOCKOUT_MINUTES = 24 * 60;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

export interface SessionGrant {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  sessionExpiresAt: Date;
  user: MeDto;
}

export type LoginResult = { kind: 'mfa_required'; mfaToken: string } | ({ kind: 'session' } & SessionGrant);

interface SessionRow {
  id: number;
  user_id: number;
  family_id: string;
  refresh_token_hash: string;
  ip_address: string | null;
  user_agent: string | null;
  mfa_verified: number;
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date;
  revoked_at: Date | null;
  revoke_reason: string | null;
}

export interface SessionSummary {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  signedInAt: string;
  lastActiveAt: string;
  expiresAt: string;
  current: boolean;
}

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Employee ID or password is incorrect');
const sessionRevoked = () =>
  new AppError(401, 'SESSION_REVOKED', 'Your session has ended. Please sign in again.');

export class AuthService {
  constructor(private readonly ctx: AppContext) {}

  private get db(): Knex {
    return this.ctx.db;
  }

  // ---------------------------------------------------------------------------
  // Login
  // ---------------------------------------------------------------------------

  /** Sign-in with Employee ID and password (docs/04 §3.1). */
  async login(employeeId: string, password: string, meta: RequestMeta): Promise<LoginResult> {
    const identifier = normalizeEmployeeId(employeeId);
    const user = await findUserByEmployeeId(this.db, identifier);
    if (!user) {
      await verifyAgainstDummy(password);
      await this.recordLogin({ identifier, success: false, reason: 'unknown_user', meta });
      throw invalidCredentials();
    }

    this.assertNotLocked(user);
    const ok = await verifyPassword(user.password_hash, password);
    if (!ok) {
      await this.registerFailure(user, 'bad_password', meta);
      throw invalidCredentials();
    }
    // Only reveal account state after the correct password was supplied.
    if (user.status !== 'active') {
      await this.recordLogin({ identifier, userId: user.id, success: false, reason: 'deactivated', meta });
      throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is not active. Contact your administrator.');
    }

    if (user.mfa_enabled) {
      return { kind: 'mfa_required', mfaToken: await this.ctx.tokens.signMfaChallenge(user.uuid) };
    }
    return { kind: 'session', ...(await this.completeLogin(user, meta, false)) };
  }

  async verifyMfa(
    mfaToken: string,
    input: { code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<SessionGrant> {
    let userUuid: string;
    try {
      userUuid = await this.ctx.tokens.verifyMfaChallenge(mfaToken);
    } catch {
      throw new AppError(401, 'MFA_CHALLENGE_EXPIRED', 'Your sign-in attempt expired. Please sign in again.');
    }
    const user = await findUserByUuid(this.db, userUuid);
    if (!user || user.status !== 'active' || !user.mfa_enabled || !user.mfa_secret_enc)
      throw invalidCredentials();
    this.assertNotLocked(user);

    const ok = input.recoveryCode
      ? await this.consumeRecoveryCode(user.id, input.recoveryCode)
      : await this.consumeTotp(user, input.code ?? '');
    if (!ok) {
      await this.registerFailure(user, 'mfa_failed', meta, true);
      throw new AppError(401, 'INVALID_MFA_CODE', 'The verification code is incorrect');
    }
    if (input.recoveryCode) {
      await this.ctx.audit.record({
        actorId: user.id,
        action: 'auth.mfa_recovery_code_used',
        entityType: 'user',
        entityId: user.id,
        ...meta,
      });
    }
    return this.completeLogin(user, meta, true);
  }

  private async completeLogin(user: UserRow, meta: RequestMeta, mfaUsed: boolean): Promise<SessionGrant> {
    await this.db('users')
      .where({ id: user.id })
      .update({ failed_login_count: 0, locked_until: null, last_login_at: new Date() });
    await this.recordLogin({ identifier: user.employee_id, userId: user.id, success: true, mfaUsed, meta });
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.login',
      entityType: 'user',
      entityId: user.id,
      details: { mfa: mfaUsed },
      ...meta,
    });
    const { refreshToken, familyId, expiresAt } = await this.createSession(user.id, meta, mfaUsed);
    return this.grant(user.id, familyId, refreshToken, expiresAt);
  }

  private assertNotLocked(user: UserRow): void {
    if (user.locked_until && user.locked_until.getTime() > Date.now()) {
      const retryAfterSeconds = Math.ceil((user.locked_until.getTime() - Date.now()) / 1000);
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        'Too many failed attempts. The account is temporarily locked.',
        { retryAfterSeconds },
      );
    }
  }

  /** Counts a failure; every `threshold` consecutive failures locks the account, doubling each time (max 24 h). */
  private async registerFailure(
    user: UserRow,
    reason: 'bad_password' | 'mfa_failed',
    meta: RequestMeta,
    mfaUsed = false,
  ): Promise<void> {
    const [threshold, baseMinutes] = await Promise.all([
      this.ctx.settings.get('lockout_threshold'),
      this.ctx.settings.get('lockout_minutes'),
    ]);
    // Increment atomically so parallel attempts are all counted.
    await this.db('users').where({ id: user.id }).increment('failed_login_count', 1);
    const fresh = await findUserById(this.db, user.id);
    const count = fresh?.failed_login_count ?? user.failed_login_count + 1;
    if (count >= threshold && count % threshold === 0) {
      const minutes = Math.min(baseMinutes * 2 ** (count / threshold - 1), MAX_LOCKOUT_MINUTES);
      await this.db('users')
        .where({ id: user.id })
        .update({ locked_until: new Date(Date.now() + minutes * 60_000) });
      await this.ctx.audit.record({
        action: 'auth.account_locked',
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.email,
        details: { failedAttempts: count, minutes },
        ...meta,
      });
    }
    await this.recordLogin({
      identifier: user.employee_id,
      userId: user.id,
      success: false,
      reason,
      mfaUsed,
      meta,
    });
  }

  private async recordLogin(args: {
    /** What was typed at sign-in (the Employee ID). */
    identifier: string;
    userId?: number;
    success: boolean;
    reason?: 'bad_password' | 'unknown_user' | 'locked' | 'deactivated' | 'mfa_failed';
    mfaUsed?: boolean;
    meta: RequestMeta;
  }): Promise<void> {
    await this.db('login_history').insert({
      user_id: args.userId ?? null,
      identifier_attempted: args.identifier.slice(0, 254),
      success: args.success ? 1 : 0,
      failure_reason: args.reason ?? null,
      mfa_used: args.mfaUsed ? 1 : 0,
      ip_address: args.meta.ip,
      user_agent: args.meta.userAgent?.slice(0, 500) ?? null,
    });
  }

  // ---------------------------------------------------------------------------
  // Sessions & refresh-token rotation
  // ---------------------------------------------------------------------------

  private async createSession(
    userId: number,
    meta: RequestMeta,
    mfaVerified: boolean,
    familyId: string = randomUUID(),
    expiresAt?: Date,
    trx?: Knex.Transaction,
  ): Promise<{ refreshToken: string; familyId: string; expiresAt: Date }> {
    const refreshToken = randomToken();
    const expires =
      expiresAt ?? new Date(Date.now() + (await this.ctx.settings.get('session_max_days')) * 86_400_000);
    await (trx ?? this.db)('sessions').insert({
      user_id: userId,
      family_id: familyId,
      refresh_token_hash: sha256Hex(refreshToken),
      ip_address: meta.ip,
      user_agent: meta.userAgent?.slice(0, 500) ?? null,
      mfa_verified: mfaVerified ? 1 : 0,
      last_used_at: new Date(),
      expires_at: expires,
    });
    return { refreshToken, familyId, expiresAt: expires };
  }

  async refresh(refreshToken: string, meta: RequestMeta): Promise<SessionGrant> {
    const row = await this.db<SessionRow>('sessions')
      .where({ refresh_token_hash: sha256Hex(refreshToken) })
      .first();
    if (!row) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Please sign in again.');

    if (row.revoked_at) {
      if (row.revoke_reason === 'rotated') {
        if (Date.now() - row.revoked_at.getTime() < REFRESH_RACE_GRACE_MS) {
          // Another tab refreshed first; its new cookie is already in the browser.
          throw new AppError(401, 'REFRESH_SUPERSEDED', 'Session was refreshed by another request. Retry.');
        }
        await this.revokeFamily(row.family_id, 'reuse_detected');
        await this.ctx.audit.record({
          actorId: row.user_id,
          action: 'auth.refresh_token_reuse',
          entityType: 'user',
          entityId: row.user_id,
          details: { familyId: row.family_id },
          ...meta,
        });
      }
      throw sessionRevoked();
    }

    const idleMinutes = await this.ctx.settings.get('session_idle_minutes');
    const lastActive = (row.last_used_at ?? row.created_at).getTime();
    if (row.expires_at.getTime() <= Date.now() || Date.now() - lastActive > idleMinutes * 60_000) {
      await this.revokeFamily(row.family_id, 'expired');
      throw new AppError(401, 'SESSION_EXPIRED', 'Your session expired. Please sign in again.');
    }

    const user = await findUserById(this.db, row.user_id);
    if (!user || user.status !== 'active') {
      await this.revokeFamily(row.family_id, 'deactivated');
      throw sessionRevoked();
    }

    const next = await this.db.transaction(async (trx) => {
      const updated = await trx('sessions')
        .where({ id: row.id })
        .whereNull('revoked_at')
        .update({ revoked_at: new Date(), revoke_reason: 'rotated' });
      if (updated !== 1)
        throw new AppError(401, 'REFRESH_SUPERSEDED', 'Session was refreshed by another request. Retry.');
      return this.createSession(user.id, meta, Boolean(row.mfa_verified), row.family_id, row.expires_at, trx);
    });
    return this.grant(user.id, next.familyId, next.refreshToken, next.expiresAt);
  }

  async logout(refreshToken: string | undefined, meta: RequestMeta): Promise<void> {
    if (!refreshToken) return;
    const row = await this.db<SessionRow>('sessions')
      .where({ refresh_token_hash: sha256Hex(refreshToken) })
      .first();
    if (!row) return;
    await this.revokeFamily(row.family_id, 'logout');
    await this.ctx.realtime.recheckUser(row.user_id);
    await this.ctx.audit.record({
      actorId: row.user_id,
      action: 'auth.logout',
      entityType: 'user',
      entityId: row.user_id,
      ...meta,
    });
  }

  async logoutAll(userId: number, meta: RequestMeta): Promise<void> {
    await this.db('sessions')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date(), revoke_reason: 'logout' });
    await this.ctx.realtime.recheckUser(userId);
    await this.ctx.audit.record({
      actorId: userId,
      action: 'auth.logout_all',
      entityType: 'user',
      entityId: userId,
      ...meta,
    });
  }

  async listSessions(userId: number, currentFamilyId: string): Promise<SessionSummary[]> {
    const rows = await this.db<SessionRow>('sessions')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .where('expires_at', '>', new Date())
      .orderBy('last_used_at', 'desc');
    // The first sign-in time of each family is its oldest row.
    const firsts = await this.db('sessions')
      .whereIn(
        'family_id',
        rows.map((r) => r.family_id),
      )
      .groupBy('family_id')
      .select<{ family_id: string; first_at: Date }[]>(
        'family_id',
        this.db.raw('MIN(created_at) AS first_at'),
      );
    const firstByFamily = new Map(firsts.map((f) => [f.family_id, f.first_at]));
    return rows.map((r) => ({
      id: r.family_id,
      ipAddress: r.ip_address,
      userAgent: r.user_agent,
      signedInAt: (firstByFamily.get(r.family_id) ?? r.created_at).toISOString(),
      lastActiveAt: (r.last_used_at ?? r.created_at).toISOString(),
      expiresAt: r.expires_at.toISOString(),
      current: r.family_id === currentFamilyId,
    }));
  }

  async revokeSession(userId: number, familyId: string, meta: RequestMeta): Promise<void> {
    const updated = await this.db('sessions')
      .where({ user_id: userId, family_id: familyId })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date(), revoke_reason: 'logout' });
    if (!updated) throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found');
    await this.ctx.realtime.recheckUser(userId);
    await this.ctx.audit.record({
      actorId: userId,
      action: 'auth.session_revoked',
      entityType: 'user',
      entityId: userId,
      details: { familyId },
      ...meta,
    });
  }

  async revokeFamily(familyId: string, reason: string, trx?: Knex.Transaction): Promise<void> {
    await (trx ?? this.db)('sessions')
      .where({ family_id: familyId })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date(), revoke_reason: reason });
  }

  /** Builds the access token + profile for a session. Restrictions are recomputed from the DB each time. */
  async grant(
    userId: number,
    familyId: string,
    refreshToken: string,
    sessionExpiresAt: Date,
  ): Promise<SessionGrant> {
    const user = await findUserById(this.db, userId);
    if (!user) throw sessionRevoked();
    const restrictions = await this.restrictionsFor(user);
    const accessToken = await this.ctx.tokens.signAccess({
      sub: user.uuid,
      sid: familyId,
      rst: restrictions,
    });
    return {
      accessToken,
      expiresIn: this.ctx.tokens.accessTtl,
      refreshToken,
      sessionExpiresAt,
      user: await buildMe(this.db, user, restrictions),
    };
  }

  async restrictionsFor(user: UserRow): Promise<Restriction[]> {
    const restrictions: Restriction[] = [];
    if (user.must_change_password) restrictions.push('password_change');
    if (!user.mfa_enabled) {
      const required = new Set(await this.ctx.settings.get('mfa_required_roles'));
      const roles = await getUserRoles(this.db, user.id);
      if (roles.some((r) => required.has(r.code))) restrictions.push('mfa_setup');
    }
    return restrictions;
  }

  // ---------------------------------------------------------------------------
  // Passwords
  // ---------------------------------------------------------------------------

  private assertPolicy(password: string, user: Pick<UserRow, 'email' | 'first_name' | 'last_name'>): void {
    const problems = passwordPolicyErrors(password, {
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
    });
    if (problems.length)
      throw badRequest('WEAK_PASSWORD', 'The new password does not meet the password policy', problems);
  }

  async changePassword(
    user: UserRow,
    familyId: string,
    currentPassword: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<void> {
    if (!(await verifyPassword(user.password_hash, currentPassword))) {
      throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect');
    }
    if (currentPassword === newPassword)
      throw badRequest('PASSWORD_UNCHANGED', 'Choose a password different from the current one');
    this.assertPolicy(newPassword, user);
    const hash = await hashPassword(newPassword);
    await this.db.transaction(async (trx) => {
      await trx('users')
        .where({ id: user.id })
        .update({ password_hash: hash, password_changed_at: new Date(), must_change_password: 0 });
      // Sign out every other device; keep the session that made the change.
      await trx('sessions')
        .where({ user_id: user.id })
        .whereNot({ family_id: familyId })
        .whereNull('revoked_at')
        .update({ revoked_at: new Date(), revoke_reason: 'password_change' });
    });
    await this.ctx.realtime.recheckUser(user.id);
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.password_changed',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
  }

  /** Always succeeds from the caller's view (no account enumeration). */
  async requestPasswordReset(email: string, meta: RequestMeta): Promise<void> {
    const user = await findUserByEmail(this.db, email);
    if (!user || (user.status !== 'active' && user.status !== 'pending')) return;
    await this.sendPasswordLink(user, 'reset', meta);
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.password_reset_requested',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
  }

  /**
   * Emails a one-time set-password link: 'reset' (30 minutes) for self-service and admin resets,
   * 'invite' (72 hours) for new accounts. Using the link activates a pending account.
   */
  async sendPasswordLink(user: UserRow, purpose: 'reset' | 'invite', meta: RequestMeta): Promise<void> {
    const token = randomToken();
    await this.db('password_resets').insert({
      user_id: user.id,
      token_hash: sha256Hex(token),
      requested_ip: meta.ip,
      expires_at: new Date(Date.now() + (purpose === 'invite' ? INVITE_TTL_MS : PASSWORD_RESET_TTL_MS)),
    });
    // Token in the URL fragment: it is never sent to the server in requests, logs or Referer headers.
    const link = `${this.ctx.env.PUBLIC_BASE_URL}/reset-password#token=${token}`;
    const app = this.ctx.env.APP_NAME;
    const name = escapeHtml(user.first_name);
    const mail =
      purpose === 'invite'
        ? {
            subject: `${app}: your new account`,
            text: `Hello ${user.first_name},\n\nAn account has been created for you. Choose your password within 72 hours using this link:\n${link}\n\nYou sign in with your Employee ID: ${user.employee_id}.`,
            html: `<p>Hello ${name},</p><p>An account has been created for you. Choose your password within 72 hours:</p><p><a href="${link}">Set my password</a></p><p>You sign in with your Employee ID: <strong>${escapeHtml(user.employee_id)}</strong>.</p>`,
          }
        : {
            subject: `${app}: reset your password`,
            text: `Hello ${user.first_name},\n\nUse this link within 30 minutes to set a new password:\n${link}\n\nIf you did not ask for this, ignore this email. Your password stays the same.`,
            html: `<p>Hello ${name},</p><p>Use this link within 30 minutes to set a new password:</p><p><a href="${link}">Reset my password</a></p><p>If you did not ask for this, ignore this email. Your password stays the same.</p>`,
          };
    try {
      await this.ctx.mailer.send({ to: user.email, ...mail });
    } catch (err) {
      this.ctx.logger.error({ err, userId: user.id, purpose }, 'Failed to send password link email');
    }
  }

  async resetPassword(token: string, newPassword: string, meta: RequestMeta): Promise<void> {
    const reset = await this.db('password_resets')
      .where({ token_hash: sha256Hex(token) })
      .whereNull('used_at')
      .where('expires_at', '>', new Date())
      .first<{ id: number; user_id: number } | undefined>('id', 'user_id');
    const user = reset ? await findUserById(this.db, reset.user_id) : undefined;
    if (!reset || !user || user.status === 'deactivated' || user.status === 'locked') {
      throw badRequest('INVALID_RESET_TOKEN', 'This reset link is invalid or has expired');
    }
    this.assertPolicy(newPassword, user);
    const hash = await hashPassword(newPassword);
    await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({
        password_hash: hash,
        password_changed_at: new Date(),
        must_change_password: 0,
        failed_login_count: 0,
        locked_until: null,
        status: 'active', // an invited (pending) user becomes active by setting a password
      });
      await trx('password_resets')
        .where({ user_id: user.id })
        .whereNull('used_at')
        .update({ used_at: new Date() });
      await trx('sessions')
        .where({ user_id: user.id })
        .whereNull('revoked_at')
        .update({ revoked_at: new Date(), revoke_reason: 'password_change' });
    });
    await this.ctx.realtime.recheckUser(user.id);
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.password_reset',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
  }

  // ---------------------------------------------------------------------------
  // MFA (TOTP + recovery codes)
  // ---------------------------------------------------------------------------

  async beginMfaSetup(user: UserRow): Promise<{ secret: string; otpauthUrl: string; qrSvg: string }> {
    if (user.mfa_enabled)
      throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Two-step verification is already on');
    const secret = generateTotpSecret();
    await this.db('users')
      .where({ id: user.id })
      .update({ mfa_pending_secret_enc: encryptSecret(secret, this.ctx.mfaKey) });
    const url = otpauthUrl(secret, user.email, this.ctx.env.APP_NAME);
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, otpauthUrl: url, qrSvg };
  }

  async confirmMfaSetup(user: UserRow, familyId: string, code: string, meta: RequestMeta): Promise<string[]> {
    if (user.mfa_enabled)
      throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Two-step verification is already on');
    if (!user.mfa_pending_secret_enc)
      throw badRequest('MFA_SETUP_NOT_STARTED', 'Start two-step verification setup first');
    const secret = decryptSecret(user.mfa_pending_secret_enc, this.ctx.mfaKey);
    const step = verifyTotp(secret, code);
    if (step === null) throw badRequest('INVALID_MFA_CODE', 'The verification code is incorrect');
    const codes = await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({
        mfa_enabled: 1,
        mfa_secret_enc: user.mfa_pending_secret_enc,
        mfa_pending_secret_enc: null,
        mfa_last_used_step: step,
      });
      await trx('sessions')
        .where({ family_id: familyId })
        .whereNull('revoked_at')
        .update({ mfa_verified: 1 });
      return this.replaceRecoveryCodes(user.id, trx);
    });
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.mfa_enabled',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
    return codes;
  }

  async disableMfa(user: UserRow, password: string, code: string, meta: RequestMeta): Promise<void> {
    if (!user.mfa_enabled) throw new AppError(409, 'MFA_NOT_ENABLED', 'Two-step verification is not on');
    const required = new Set(await this.ctx.settings.get('mfa_required_roles'));
    if ((await getUserRoles(this.db, user.id)).some((r) => required.has(r.code))) {
      throw new AppError(403, 'MFA_REQUIRED_BY_POLICY', 'Your role requires two-step verification');
    }
    if (!(await verifyPassword(user.password_hash, password)) || !(await this.consumeTotp(user, code))) {
      throw badRequest('INVALID_CREDENTIALS', 'Password or verification code is incorrect');
    }
    await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({
        mfa_enabled: 0,
        mfa_secret_enc: null,
        mfa_pending_secret_enc: null,
        mfa_last_used_step: null,
      });
      await trx('mfa_recovery_codes').where({ user_id: user.id }).delete();
    });
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.mfa_disabled',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
  }

  async regenerateRecoveryCodes(user: UserRow, password: string, meta: RequestMeta): Promise<string[]> {
    if (!user.mfa_enabled) throw new AppError(409, 'MFA_NOT_ENABLED', 'Two-step verification is not on');
    if (!(await verifyPassword(user.password_hash, password)))
      throw badRequest('INVALID_CREDENTIALS', 'Password is incorrect');
    const codes = await this.db.transaction((trx) => this.replaceRecoveryCodes(user.id, trx));
    await this.ctx.audit.record({
      actorId: user.id,
      action: 'auth.mfa_recovery_codes_regenerated',
      entityType: 'user',
      entityId: user.id,
      ...meta,
    });
    return codes;
  }

  async remainingRecoveryCodes(userId: number): Promise<number> {
    const [row] = await this.db('mfa_recovery_codes')
      .where({ user_id: userId })
      .whereNull('used_at')
      .count<{ c: number }[]>({ c: '*' });
    return Number(row?.c ?? 0);
  }

  private async replaceRecoveryCodes(userId: number, trx: Knex.Transaction): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const chars = Array.from(
        { length: 8 },
        () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)],
      ).join('');
      return `${chars.slice(0, 4)}-${chars.slice(4)}`;
    });
    // Recovery codes are high-entropy, so cheaper argon2 parameters are sufficient.
    const hashes = await Promise.all(
      codes.map((c) =>
        argon2.hash(normaliseRecoveryCode(c), {
          type: argon2.argon2id,
          memoryCost: 19_456,
          timeCost: 2,
          parallelism: 1,
        }),
      ),
    );
    await trx('mfa_recovery_codes').where({ user_id: userId }).delete();
    await trx('mfa_recovery_codes').insert(hashes.map((code_hash) => ({ user_id: userId, code_hash })));
    return codes;
  }

  private async consumeTotp(user: UserRow, code: string): Promise<boolean> {
    if (!user.mfa_secret_enc) return false;
    const secret = decryptSecret(user.mfa_secret_enc, this.ctx.mfaKey);
    const step = verifyTotp(secret, code, { lastUsedStep: user.mfa_last_used_step });
    if (step === null) return false;
    // Conditional update closes the race where the same code is submitted twice concurrently.
    const updated = await this.db('users')
      .where({ id: user.id })
      .where((q) => q.whereNull('mfa_last_used_step').orWhere('mfa_last_used_step', '<', step))
      .update({ mfa_last_used_step: step });
    return updated === 1;
  }

  private async consumeRecoveryCode(userId: number, input: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(input);
    if (normalised.length !== 8) return false;
    const rows = await this.db('mfa_recovery_codes')
      .where({ user_id: userId })
      .whereNull('used_at')
      .select<{ id: number; code_hash: string }[]>('id', 'code_hash');
    for (const row of rows) {
      if (await verifyPassword(row.code_hash, normalised)) {
        const updated = await this.db('mfa_recovery_codes')
          .where({ id: row.id })
          .whereNull('used_at')
          .update({ used_at: new Date() });
        return updated === 1;
      }
    }
    return false;
  }
}

function normaliseRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
