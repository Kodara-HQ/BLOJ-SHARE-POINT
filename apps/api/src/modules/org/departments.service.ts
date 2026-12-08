import type { RoleCode } from '@dmcs/shared';
import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { ensureStorageLayout } from '../storage/paths.js';
import { adminScope, canAdministerDepartment, isSuperAdmin, type Principal } from '../rbac/principal.js';
import { findUserByUuid } from '../users/users.repo.js';

export interface DepartmentDto {
  id: number;
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
  storageQuotaBytes: number | null;
  head: { uuid: string; displayName: string } | null;
  memberCount: number;
}

export interface MemberDto {
  uuid: string;
  email: string;
  displayName: string;
  jobTitle: string | null;
  status: string;
  roles: { code: RoleCode; name: string; departmentId: number | null }[];
}

/** Roles a department manager may hand out to members (docs/03 §3). */
export const MEMBER_ROLES = ['employee', 'viewer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export class DepartmentsService {
  constructor(private readonly ctx: AppContext) {}

  private get db(): Knex {
    return this.ctx.db;
  }

  async list(includeInactive: boolean): Promise<DepartmentDto[]> {
    const q = this.db('departments as d')
      .leftJoin('users as h', 'h.id', 'd.head_user_id')
      .select<
        {
          id: number;
          code: string;
          name: string;
          description: string | null;
          is_active: number;
          storage_quota_bytes: number | string | null;
          head_uuid: string | null;
          head_first: string | null;
          head_last: string | null;
          member_count: number;
        }[]
      >(
        'd.id',
        'd.code',
        'd.name',
        'd.description',
        'd.is_active',
        'd.storage_quota_bytes',
        'h.uuid as head_uuid',
        'h.first_name as head_first',
        'h.last_name as head_last',
        this.db('users as m')
          .count('*')
          .whereRaw('m.department_id = d.id')
          .whereNot('m.status', 'deactivated')
          .as('member_count'),
      )
      .orderBy('d.name');
    if (!includeInactive) q.where('d.is_active', 1);
    const rows = await q;
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isActive: Boolean(r.is_active),
      storageQuotaBytes: r.storage_quota_bytes === null ? null : Number(r.storage_quota_bytes),
      head: r.head_uuid ? { uuid: r.head_uuid, displayName: `${r.head_first} ${r.head_last}` } : null,
      memberCount: Number(r.member_count),
    }));
  }

  async get(id: number): Promise<DepartmentDto> {
    const dept = (await this.list(true)).find((d) => d.id === id);
    if (!dept) throw notFound('DEPARTMENT_NOT_FOUND', 'Department not found');
    return dept;
  }

  private async headId(uuid: string | null | undefined): Promise<number | null | undefined> {
    if (uuid === undefined) return undefined;
    if (uuid === null) return null;
    const user = await findUserByUuid(this.db, uuid);
    if (!user || user.status === 'deactivated')
      throw badRequest('UNKNOWN_USER', 'The selected head is not an active user');
    return user.id;
  }

  /** The head of a department also holds the Department Head role scoped to it. */
  private async ensureHeadRole(trx: Knex.Transaction, userId: number, departmentId: number, actorId: number) {
    const role = await trx('roles').where({ code: 'dept_head' }).first<{ id: number }>('id');
    const exists = await trx('user_roles')
      .where({ user_id: userId, role_id: role.id, department_id: departmentId })
      .first('id');
    if (!exists) {
      await trx('user_roles').insert({
        user_id: userId,
        role_id: role.id,
        department_id: departmentId,
        assigned_by: actorId,
      });
    }
  }

  async create(
    actor: Principal,
    input: {
      code: string;
      name: string;
      description?: string | null;
      headUserUuid?: string | null;
      storageQuotaBytes?: number | null;
    },
    meta: RequestMeta,
  ): Promise<DepartmentDto> {
    if (await this.db('departments').where({ code: input.code }).orWhere({ name: input.name }).first('id')) {
      throw conflict('DEPARTMENT_EXISTS', 'A department with this code or name already exists');
    }
    const headId = await this.headId(input.headUserUuid);
    // Create the storage folder first: a department without one could never hold documents.
    await ensureStorageLayout(this.ctx.env.STORAGE_ROOT, [input.code]);
    const id = await this.db.transaction(async (trx) => {
      const [deptId] = await trx('departments').insert({
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        storage_quota_bytes: input.storageQuotaBytes ?? null,
        head_user_id: headId ?? null,
      });
      if (headId) await this.ensureHeadRole(trx, headId, deptId!, actor.userId);
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'department.created',
          entityType: 'department',
          entityId: deptId,
          entityLabel: input.code,
          departmentId: deptId,
          details: { name: input.name, headUserId: headId ?? null },
          ...meta,
        },
        trx,
      );
      return deptId!;
    });
    return this.get(id);
  }

  async update(
    actor: Principal,
    id: number,
    patch: {
      name?: string;
      description?: string | null;
      headUserUuid?: string | null;
      storageQuotaBytes?: number | null;
      isActive?: boolean;
    },
    meta: RequestMeta,
  ): Promise<DepartmentDto> {
    const before = await this.get(id);
    const headId = await this.headId(patch.headUserUuid);
    const changes: Record<string, unknown> = {};
    if (patch.name !== undefined && patch.name !== before.name) {
      if (await this.db('departments').where({ name: patch.name }).whereNot({ id }).first('id')) {
        throw conflict('DEPARTMENT_EXISTS', 'A department with this name already exists');
      }
      changes.name = patch.name;
    }
    if (patch.description !== undefined) changes.description = patch.description;
    if (patch.storageQuotaBytes !== undefined) changes.storage_quota_bytes = patch.storageQuotaBytes;
    if (patch.isActive !== undefined) changes.is_active = patch.isActive ? 1 : 0;
    if (headId !== undefined) changes.head_user_id = headId;
    if (!Object.keys(changes).length) return before;
    await this.db.transaction(async (trx) => {
      await trx('departments').where({ id }).update(changes);
      if (headId) await this.ensureHeadRole(trx, headId, id, actor.userId);
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'department.updated',
          entityType: 'department',
          entityId: id,
          entityLabel: before.code,
          departmentId: id,
          details: { before, after: changes },
          ...meta,
        },
        trx,
      );
    });
    return this.get(id);
  }

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  assertCanManageMembers(actor: Principal, departmentId: number): void {
    if (!canAdministerDepartment(actor, 'admin.department_members.manage', departmentId)) throw forbidden();
  }

  async members(departmentId: number): Promise<MemberDto[]> {
    await this.get(departmentId);
    const users = await this.db('users')
      .where({ department_id: departmentId })
      .orderBy(['first_name', 'last_name'])
      .select<
        {
          id: number;
          uuid: string;
          email: string;
          first_name: string;
          last_name: string;
          job_title: string | null;
          status: string;
        }[]
      >('id', 'uuid', 'email', 'first_name', 'last_name', 'job_title', 'status');
    const roles = users.length
      ? await this.db('user_roles as ur')
          .join('roles as r', 'r.id', 'ur.role_id')
          .whereIn(
            'ur.user_id',
            users.map((u) => u.id),
          )
          .orderBy('r.rank_level', 'desc')
          .select<{ user_id: number; code: RoleCode; name: string; department_id: number | null }[]>(
            'ur.user_id',
            'r.code',
            'r.name',
            'ur.department_id',
          )
      : [];
    return users.map((u) => ({
      uuid: u.uuid,
      email: u.email,
      displayName: `${u.first_name} ${u.last_name}`,
      jobTitle: u.job_title,
      status: u.status,
      roles: roles
        .filter((r) => r.user_id === u.id)
        .map((r) => ({ code: r.code, name: r.name, departmentId: r.department_id })),
    }));
  }

  private async rankOf(userId: number): Promise<number> {
    const row = await this.db('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where('ur.user_id', userId)
      .max<{ rank: number | null }>('r.rank_level as rank')
      .first();
    return Number(row?.rank ?? 0);
  }

  private async assertOutranks(actor: Principal, userId: number): Promise<void> {
    if (userId === actor.userId) throw forbidden('You cannot change your own department membership');
    if (!isSuperAdmin(actor) && (await this.rankOf(userId)) >= actor.maxRank) {
      throw new AppError(403, 'RANK_TOO_LOW', 'You can only manage users with a lower role than your own');
    }
  }

  async addMember(
    actor: Principal,
    departmentId: number,
    input: { userUuid: string; roleCode: MemberRole },
    meta: RequestMeta,
  ): Promise<MemberDto[]> {
    this.assertCanManageMembers(actor, departmentId);
    const dept = await this.get(departmentId);
    if (!dept.isActive) throw conflict('DEPARTMENT_INACTIVE', 'This department is inactive');
    const user = await findUserByUuid(this.db, input.userUuid);
    if (!user || user.status === 'deactivated') throw notFound('USER_NOT_FOUND', 'User not found');
    await this.assertOutranks(actor, user.id);
    // Moving someone out of another department needs authority over that department too.
    if (
      user.department_id !== null &&
      user.department_id !== departmentId &&
      !canAdministerDepartment(actor, 'admin.department_members.manage', user.department_id)
    ) {
      throw new AppError(
        409,
        'MEMBER_OF_OTHER_DEPARTMENT',
        'This user belongs to another department. Ask an administrator to move them.',
      );
    }
    await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({ department_id: departmentId });
      const role = await trx('roles').where({ code: input.roleCode }).first<{ id: number }>('id');
      const has = await trx('user_roles')
        .where({ user_id: user.id, role_id: role.id })
        .whereNull('department_id')
        .first('id');
      if (!has) {
        await trx('user_roles').insert({
          user_id: user.id,
          role_id: role.id,
          department_id: null,
          assigned_by: actor.userId,
        });
      }
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'department.member_added',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          departmentId,
          details: { department: dept.code, previousDepartmentId: user.department_id, role: input.roleCode },
          ...meta,
        },
        trx,
      );
    });
    return this.members(departmentId);
  }

  async removeMember(
    actor: Principal,
    departmentId: number,
    userUuid: string,
    meta: RequestMeta,
  ): Promise<MemberDto[]> {
    this.assertCanManageMembers(actor, departmentId);
    const dept = await this.get(departmentId);
    const user = await findUserByUuid(this.db, userUuid);
    if (!user || user.department_id !== departmentId)
      throw notFound('MEMBER_NOT_FOUND', 'This user is not a member of the department');
    await this.assertOutranks(actor, user.id);
    await this.db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({ department_id: null });
      // Roles scoped to this department go with the membership.
      await trx('user_roles').where({ user_id: user.id, department_id: departmentId }).delete();
      await trx('departments')
        .where({ id: departmentId, head_user_id: user.id })
        .update({ head_user_id: null });
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'department.member_removed',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          departmentId,
          details: { department: dept.code },
          ...meta,
        },
        trx,
      );
    });
    return this.members(departmentId);
  }

  /** Whether `actor` may see inactive departments (department administrators). */
  static seesInactive(actor: Principal): boolean {
    return adminScope(actor, 'admin.departments.manage') !== null;
  }
}
