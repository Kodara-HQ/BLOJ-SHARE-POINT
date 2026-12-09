import { normalizeEmployeeId } from '@dmcs/shared';
import { randomUUID } from 'node:crypto';
import type { RoleCode } from '@dmcs/shared';
import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { hashPassword, passwordPolicyErrors } from '../auth/passwords.js';
import { adminScope, isSuperAdmin, type Principal } from '../rbac/principal.js';
import { findUserByUuid, type UserRow, type UserStatus } from './users.repo.js';

export interface RoleAssignment {
  roleCode: RoleCode;
  departmentId: number | null;
}

export interface UserSummaryDto {
  uuid: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  jobTitle: string | null;
  department: { id: number; code: string; name: string } | null;
}

export interface UserAdminDto extends UserSummaryDto {
  /** Sign-in name; only user administrators and the person themself see it. */
  employeeId: string;
  phone: string | null;
  status: UserStatus;
  roles: { code: RoleCode; name: string; departmentId: number | null }[];
  mfaEnabled: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface ListUsersQuery {
  q?: string;
  departmentId?: number;
  status?: UserStatus;
  limit: number;
  offset: number;
}

interface UserListRow extends UserRow {
  dept_code: string | null;
  dept_name: string | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Escapes LIKE wildcards in user input. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function assertPasswordPolicy(
  password: string,
  who: { email: string; firstName: string; lastName: string },
): void {
  const problems = passwordPolicyErrors(password, who);
  if (problems.length) {
    throw badRequest('WEAK_PASSWORD', 'The password does not meet the password policy', problems);
  }
}

export class UsersAdminService {
  private readonly auth: AuthService;

  constructor(private readonly ctx: AppContext) {
    this.auth = new AuthService(ctx);
  }

  private get db(): Knex {
    return this.ctx.db;
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  private summary(r: UserListRow): UserSummaryDto {
    return {
      uuid: r.uuid,
      email: r.email,
      firstName: r.first_name,
      lastName: r.last_name,
      displayName: `${r.first_name} ${r.last_name}`,
      jobTitle: r.job_title,
      department:
        r.department_id !== null ? { id: r.department_id, code: r.dept_code!, name: r.dept_name! } : null,
    };
  }

  private async toAdminDtos(rows: UserListRow[]): Promise<UserAdminDto[]> {
    const roles = rows.length
      ? await this.db('user_roles as ur')
          .join('roles as r', 'r.id', 'ur.role_id')
          .whereIn(
            'ur.user_id',
            rows.map((r) => r.id),
          )
          .orderBy('r.rank_level', 'desc')
          .select<{ user_id: number; code: RoleCode; name: string; department_id: number | null }[]>(
            'ur.user_id',
            'r.code',
            'r.name',
            'ur.department_id',
          )
      : [];
    return rows.map((r) => ({
      ...this.summary(r),
      employeeId: r.employee_id,
      phone: r.phone,
      status: r.status,
      roles: roles
        .filter((x) => x.user_id === r.id)
        .map((x) => ({ code: x.code, name: x.name, departmentId: x.department_id })),
      mfaEnabled: Boolean(r.mfa_enabled),
      lockedUntil: r.locked_until && r.locked_until > new Date() ? r.locked_until.toISOString() : null,
      lastLoginAt: iso(r.last_login_at),
      createdAt: r.created_at.toISOString(),
    }));
  }

  private baseQuery() {
    return this.db('users as u')
      .leftJoin('departments as dep', 'dep.id', 'u.department_id')
      .select<UserListRow[]>('u.*', 'dep.code as dept_code', 'dep.name as dept_name');
  }

  /** Directory for everyone (active users, minimal fields); full records for user administrators. */
  async list(
    actor: Principal,
    query: ListUsersQuery,
  ): Promise<{ data: (UserSummaryDto | UserAdminDto)[]; total: number }> {
    const isAdmin = adminScope(actor, 'admin.users.manage')?.scope === 'company';
    const q = this.baseQuery();
    if (!isAdmin) q.where('u.status', 'active');
    else if (query.status) q.where('u.status', query.status);
    if (query.departmentId !== undefined) q.where('u.department_id', query.departmentId);
    if (query.q) {
      const term = `%${likeEscape(query.q.trim())}%`;
      q.where((w) =>
        w
          .where('u.email', 'like', term)
          .orWhere((e) => (isAdmin ? e.where('u.employee_id', 'like', term) : e.whereRaw('1 = 0')))
          .orWhere('u.first_name', 'like', term)
          .orWhere('u.last_name', 'like', term)
          .orWhereRaw("CONCAT(u.first_name, ' ', u.last_name) LIKE ?", [term]),
      );
    }
    const countQuery = q.clone().clearSelect().clearOrder().count<{ n: number }[]>({ n: '*' });
    const [rows, countRows] = await Promise.all([
      q
        .orderBy([{ column: 'u.first_name' }, { column: 'u.last_name' }, { column: 'u.id' }])
        .limit(query.limit)
        .offset(query.offset),
      countQuery,
    ]);
    return {
      data: isAdmin ? await this.toAdminDtos(rows) : rows.map((r) => this.summary(r)),
      total: Number(countRows[0]?.n ?? 0),
    };
  }

  async get(uuid: string): Promise<UserAdminDto> {
    const row = await this.baseQuery().where('u.uuid', uuid).first();
    if (!row) throw notFound('USER_NOT_FOUND', 'User not found');
    return (await this.toAdminDtos([row as UserListRow]))[0]!;
  }

  // -------------------------------------------------------------------------
  // Guards
  // -------------------------------------------------------------------------

  private async target(uuid: string): Promise<UserRow> {
    const user = await findUserByUuid(this.db, uuid);
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    return user;
  }

  private async maxRankOf(userId: number, trx: Knex | Knex.Transaction = this.db): Promise<number> {
    const row = await trx('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where('ur.user_id', userId)
      .max<{ rank: number | null }>('r.rank_level as rank')
      .first();
    return Number(row?.rank ?? 0);
  }

  /** User administrators may only act on accounts below their own rank (Super Admins on anyone else). */
  private async assertCanManage(actor: Principal, target: UserRow): Promise<void> {
    if (target.id === actor.userId) {
      throw forbidden('Use your own profile and security pages to change your account');
    }
    if (isSuperAdmin(actor)) return;
    if ((await this.maxRankOf(target.id)) >= actor.maxRank) {
      throw new AppError(403, 'RANK_TOO_LOW', 'You can only manage users with a lower role than your own');
    }
  }

  private async activeSuperAdminsOtherThan(userId: number, trx: Knex | Knex.Transaction): Promise<number> {
    const row = await trx('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .join('users as u', 'u.id', 'ur.user_id')
      .where({ 'r.code': 'super_admin', 'u.status': 'active' })
      .whereNot('u.id', userId)
      .countDistinct<{ n: number }[]>({ n: 'u.id' });
    return Number(row[0]?.n ?? 0);
  }

  private async assertNotLastSuperAdmin(userId: number, trx: Knex | Knex.Transaction): Promise<void> {
    const isSuper = await trx('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where({ 'ur.user_id': userId, 'r.code': 'super_admin' })
      .first('ur.id');
    if (isSuper && (await this.activeSuperAdminsOtherThan(userId, trx)) === 0) {
      throw conflict(
        'LAST_SUPER_ADMIN',
        'The last active Super Administrator cannot be removed or deactivated',
      );
    }
  }

  /** Validates assignments and enforces the rank rule for every role being added or removed. */
  private async resolveRoles(
    actor: Principal,
    requested: RoleAssignment[],
    current: { role_id: number; code: RoleCode; rank_level: number; department_id: number | null }[],
    trx: Knex.Transaction,
  ) {
    const roles = await trx('roles').select<{ id: number; code: RoleCode; rank_level: number }[]>(
      'id',
      'code',
      'rank_level',
    );
    const byCode = new Map(roles.map((r) => [r.code, r]));
    const deptIds = new Set((await trx('departments').select<{ id: number }[]>('id')).map((d) => d.id));
    const wanted = new Map<
      string,
      { roleId: number; code: RoleCode; rank: number; departmentId: number | null }
    >();
    for (const a of requested) {
      const role = byCode.get(a.roleCode);
      if (!role) throw badRequest('UNKNOWN_ROLE', `Unknown role ${a.roleCode}`);
      if (a.departmentId !== null && !deptIds.has(a.departmentId)) {
        throw badRequest('UNKNOWN_DEPARTMENT', 'Department not found');
      }
      wanted.set(`${role.id}:${a.departmentId ?? 0}`, {
        roleId: role.id,
        code: role.code,
        rank: role.rank_level,
        departmentId: a.departmentId,
      });
    }
    const existing = new Map(current.map((c) => [`${c.role_id}:${c.department_id ?? 0}`, c]));
    const added = [...wanted.entries()].filter(([k]) => !existing.has(k)).map(([, v]) => v);
    const removed = [...existing.entries()].filter(([k]) => !wanted.has(k)).map(([, v]) => v);
    if (!isSuperAdmin(actor)) {
      const tooHigh = [...added.map((a) => a.rank), ...removed.map((r) => r.rank_level)].some(
        (rank) => rank >= actor.maxRank,
      );
      if (tooHigh)
        throw new AppError(403, 'RANK_TOO_LOW', 'You can only assign or remove roles below your own');
    }
    return { added, removed };
  }

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  async create(
    actor: Principal,
    input: {
      employeeId: string;
      email: string;
      firstName: string;
      lastName: string;
      jobTitle?: string | null;
      phone?: string | null;
      departmentId?: number | null;
      roles: RoleAssignment[];
      password: string;
      mustChangePassword: boolean;
    },
    meta: RequestMeta,
  ): Promise<UserAdminDto> {
    const email = input.email.trim().toLowerCase();
    if (await this.db('users').where({ email }).first('id')) {
      throw conflict('EMAIL_TAKEN', 'A user with this email already exists');
    }
    const employeeId = normalizeEmployeeId(input.employeeId);
    await this.assertEmployeeIdFree(employeeId);
    if (
      input.departmentId !== undefined &&
      input.departmentId !== null &&
      !(await this.db('departments').where({ id: input.departmentId }).first('id'))
    ) {
      throw badRequest('UNKNOWN_DEPARTMENT', 'Department not found');
    }
    // The administrator sets the starting password; no invitation email is sent.
    assertPasswordPolicy(input.password, { email, firstName: input.firstName, lastName: input.lastName });
    const passwordHash = await hashPassword(input.password);
    const uuid = randomUUID();
    await this.db.transaction(async (trx) => {
      const { added } = await this.resolveRoles(actor, input.roles, [], trx);
      const [id] = await trx('users').insert({
        uuid,
        employee_id: employeeId,
        email,
        password_hash: passwordHash,
        first_name: input.firstName,
        last_name: input.lastName,
        job_title: input.jobTitle ?? null,
        phone: input.phone ?? null,
        department_id: input.departmentId ?? null,
        status: 'active',
        must_change_password: input.mustChangePassword ? 1 : 0,
        password_changed_at: new Date(),
        created_by: actor.userId,
      });
      if (added.length) {
        await trx('user_roles').insert(
          added.map((r) => ({
            user_id: id,
            role_id: r.roleId,
            department_id: r.departmentId,
            assigned_by: actor.userId,
          })),
        );
      }
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'user.created',
          entityType: 'user',
          entityId: id,
          entityLabel: email,
          departmentId: input.departmentId ?? null,
          details: {
            roles: added.map((r) => ({ role: r.code, departmentId: r.departmentId })),
            mustChangePassword: input.mustChangePassword,
          },
          ...meta,
        },
        trx,
      );
    });
    return this.get(uuid);
  }

  /**
   * Sets a user's password directly (new starting password, forgotten password, or activating
   * an account that was still waiting for an invitation). Signs the user out everywhere.
   */
  async setPassword(
    actor: Principal,
    uuid: string,
    input: { password: string; mustChangePassword: boolean },
    meta: RequestMeta,
  ): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    if (user.status === 'deactivated') throw conflict('ACCOUNT_DEACTIVATED', 'Activate the account first');
    assertPasswordPolicy(input.password, {
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
    });
    const passwordHash = await hashPassword(input.password);
    await this.db.transaction(async (trx) => {
      await trx('users')
        .where({ id: user.id })
        .update({
          password_hash: passwordHash,
          must_change_password: input.mustChangePassword ? 1 : 0,
          password_changed_at: new Date(),
          failed_login_count: 0,
          locked_until: null,
          ...((user.status === 'pending' || user.status === 'locked') && { status: 'active' }),
        });
      // Unused invitation or reset links stop working once an administrator sets the password.
      await trx('password_resets')
        .where({ user_id: user.id })
        .whereNull('used_at')
        .update({ used_at: new Date() });
      await this.revokeSessions(user.id, 'admin', trx);
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'user.password_set',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          details: { mustChangePassword: input.mustChangePassword, previousStatus: user.status },
          ...meta,
        },
        trx,
      );
    });
    await this.ctx.realtime.recheckUser(user.id);
    return this.get(uuid);
  }

  private async assertEmployeeIdFree(employeeId: string, exceptUserId?: number): Promise<void> {
    const q = this.db('users').where({ employee_id: employeeId });
    if (exceptUserId !== undefined) q.whereNot({ id: exceptUserId });
    if (await q.first('id')) throw conflict('EMPLOYEE_ID_TAKEN', 'Another user already has this Employee ID');
  }

  async update(
    actor: Principal,
    uuid: string,
    patch: {
      employeeId?: string;
      email?: string;
      firstName?: string;
      lastName?: string;
      jobTitle?: string | null;
      phone?: string | null;
      departmentId?: number | null;
    },
    meta: RequestMeta,
  ): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    const changes: Record<string, unknown> = {};
    if (patch.email !== undefined && patch.email.toLowerCase() !== user.email) {
      const email = patch.email.toLowerCase();
      if (await this.db('users').where({ email }).whereNot({ id: user.id }).first('id')) {
        throw conflict('EMAIL_TAKEN', 'A user with this email already exists');
      }
      changes.email = email;
    }
    if (patch.employeeId !== undefined && normalizeEmployeeId(patch.employeeId) !== user.employee_id) {
      const employeeId = normalizeEmployeeId(patch.employeeId);
      await this.assertEmployeeIdFree(employeeId, user.id);
      changes.employee_id = employeeId;
    }
    if (patch.firstName !== undefined) changes.first_name = patch.firstName;
    if (patch.lastName !== undefined) changes.last_name = patch.lastName;
    if (patch.jobTitle !== undefined) changes.job_title = patch.jobTitle;
    if (patch.phone !== undefined) changes.phone = patch.phone;
    if (patch.departmentId !== undefined && patch.departmentId !== user.department_id) {
      if (
        patch.departmentId !== null &&
        !(await this.db('departments').where({ id: patch.departmentId }).first('id'))
      ) {
        throw badRequest('UNKNOWN_DEPARTMENT', 'Department not found');
      }
      changes.department_id = patch.departmentId;
    }
    if (Object.keys(changes).length) {
      const before = Object.fromEntries(
        Object.keys(changes).map((k) => [k, (user as unknown as Record<string, unknown>)[k] ?? null]),
      );
      await this.db('users').where({ id: user.id }).update(changes);
      await this.ctx.audit.record({
        actorId: actor.userId,
        action: 'user.updated',
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.email,
        details: { before, after: changes },
        ...meta,
      });
    }
    return this.get(uuid);
  }

  async setRoles(
    actor: Principal,
    uuid: string,
    roles: RoleAssignment[],
    meta: RequestMeta,
  ): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    await this.db.transaction(async (trx) => {
      // Lock the user's role rows so concurrent edits can't race the last-Super-Admin check.
      const current = await trx('user_roles as ur')
        .join('roles as r', 'r.id', 'ur.role_id')
        .where('ur.user_id', user.id)
        .forUpdate()
        .select<
          { id: number; role_id: number; code: RoleCode; rank_level: number; department_id: number | null }[]
        >('ur.id', 'ur.role_id', 'r.code', 'r.rank_level', 'ur.department_id');
      const { added, removed } = await this.resolveRoles(actor, roles, current, trx);
      if (removed.some((r) => r.code === 'super_admin') && !added.some((a) => a.code === 'super_admin')) {
        if (user.status === 'active' && (await this.activeSuperAdminsOtherThan(user.id, trx)) === 0) {
          throw conflict('LAST_SUPER_ADMIN', 'The last active Super Administrator cannot be demoted');
        }
      }
      if (removed.length) {
        await trx('user_roles')
          .whereIn(
            'id',
            current.filter((c) => removed.includes(c)).map((c) => c.id),
          )
          .delete();
      }
      if (added.length) {
        await trx('user_roles').insert(
          added.map((r) => ({
            user_id: user.id,
            role_id: r.roleId,
            department_id: r.departmentId,
            assigned_by: actor.userId,
          })),
        );
      }
      if (added.length || removed.length) {
        await this.ctx.audit.record(
          {
            actorId: actor.userId,
            action: 'user.roles_changed',
            entityType: 'user',
            entityId: user.id,
            entityLabel: user.email,
            details: {
              before: current.map((c) => ({ role: c.code, departmentId: c.department_id })),
              added: added.map((a) => ({ role: a.code, departmentId: a.departmentId })),
              removed: removed.map((r) => ({ role: r.code, departmentId: r.department_id })),
            },
            ...meta,
          },
          trx,
        );
      }
    });
    return this.get(uuid);
  }

  private async revokeSessions(
    userId: number,
    reason: 'admin' | 'deactivated',
    trx: Knex | Knex.Transaction = this.db,
  ) {
    await trx('sessions')
      .where({ user_id: userId })
      .whereNull('revoked_at')
      .update({ revoked_at: new Date(), revoke_reason: reason });
  }

  async deactivate(actor: Principal, uuid: string, meta: RequestMeta): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    if (user.status === 'deactivated') return this.get(uuid);
    await this.db.transaction(async (trx) => {
      await this.assertNotLastSuperAdmin(user.id, trx);
      await trx('users').where({ id: user.id }).update({ status: 'deactivated', deactivated_at: new Date() });
      await this.revokeSessions(user.id, 'deactivated', trx);
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'user.deactivated',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          ...meta,
        },
        trx,
      );
    });
    // Open browsers of this user are signed out now, not at their next request.
    await this.ctx.realtime.recheckUser(user.id);
    return this.get(uuid);
  }

  async activate(actor: Principal, uuid: string, meta: RequestMeta): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    if (user.status === 'pending') {
      throw conflict(
        'ACCOUNT_PENDING',
        'This account is waiting for its first password. Set a password for it instead.',
      );
    }
    if (user.status !== 'active') {
      await this.db('users')
        .where({ id: user.id })
        .update({ status: 'active', deactivated_at: null, failed_login_count: 0, locked_until: null });
      await this.ctx.audit.record({
        actorId: actor.userId,
        action: 'user.activated',
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.email,
        details: { previousStatus: user.status },
        ...meta,
      });
    }
    return this.get(uuid);
  }

  async unlock(actor: Principal, uuid: string, meta: RequestMeta): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    await this.db('users')
      .where({ id: user.id })
      .update({
        failed_login_count: 0,
        locked_until: null,
        ...(user.status === 'locked' && { status: 'active' }),
      });
    await this.ctx.audit.record({
      actorId: actor.userId,
      action: 'user.unlocked',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      ...meta,
    });
    return this.get(uuid);
  }

  /** Sends a reset link (or a fresh invitation for pending accounts). */
  async sendPasswordLink(actor: Principal, uuid: string, meta: RequestMeta): Promise<void> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    if (user.status === 'deactivated') throw conflict('ACCOUNT_DEACTIVATED', 'Activate the account first');
    const purpose = user.status === 'pending' ? 'invite' : 'reset';
    await this.auth.sendPasswordLink(user, purpose, meta);
    await this.ctx.audit.record({
      actorId: actor.userId,
      action: purpose === 'invite' ? 'user.invitation_resent' : 'user.password_reset_sent',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      ...meta,
    });
  }

  /** Clears two-step verification (lost phone). The user re-enrols at next sign-in if required. */
  async resetMfa(actor: Principal, uuid: string, meta: RequestMeta): Promise<UserAdminDto> {
    const user = await this.target(uuid);
    await this.assertCanManage(actor, user);
    await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({
        mfa_enabled: 0,
        mfa_secret_enc: null,
        mfa_pending_secret_enc: null,
        mfa_last_used_step: null,
      });
      await trx('mfa_recovery_codes').where({ user_id: user.id }).delete();
      await this.revokeSessions(user.id, 'admin', trx);
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'user.mfa_reset',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          ...meta,
        },
        trx,
      );
    });
    // Open browsers of this user are signed out now, not at their next request.
    await this.ctx.realtime.recheckUser(user.id);
    return this.get(uuid);
  }
}
