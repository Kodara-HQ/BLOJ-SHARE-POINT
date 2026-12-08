import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { adminScope, canAdministerDepartment, type Principal } from '../rbac/principal.js';
import { findUserByUuid } from '../users/users.repo.js';

export interface GroupDto {
  id: number;
  name: string;
  description: string | null;
  department: { id: number; code: string; name: string } | null;
  memberCount: number;
}

export interface GroupDetailDto extends GroupDto {
  members: { uuid: string; displayName: string; email: string; department: string | null }[];
}

interface GroupRow {
  id: number;
  name: string;
  description: string | null;
  department_id: number | null;
}

/**
 * Groups are used for sharing, ACLs and approval steps. Company-wide groups are managed by user
 * administrators; department groups also by that department's managers.
 */
export class GroupsService {
  constructor(private readonly ctx: AppContext) {}

  private get db(): Knex {
    return this.ctx.db;
  }

  async list(): Promise<GroupDto[]> {
    const rows = await this.db('user_groups as g')
      .leftJoin('departments as d', 'd.id', 'g.department_id')
      .select<(GroupRow & { dept_code: string | null; dept_name: string | null; member_count: number })[]>(
        'g.id',
        'g.name',
        'g.description',
        'g.department_id',
        'd.code as dept_code',
        'd.name as dept_name',
        this.db('user_group_members as m').count('*').whereRaw('m.group_id = g.id').as('member_count'),
      )
      .orderBy('g.name');
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      department:
        r.department_id !== null ? { id: r.department_id, code: r.dept_code!, name: r.dept_name! } : null,
      memberCount: Number(r.member_count),
    }));
  }

  async get(id: number): Promise<GroupDetailDto> {
    const group = (await this.list()).find((g) => g.id === id);
    if (!group) throw notFound('GROUP_NOT_FOUND', 'Group not found');
    const members = await this.db('user_group_members as m')
      .join('users as u', 'u.id', 'm.user_id')
      .leftJoin('departments as d', 'd.id', 'u.department_id')
      .where('m.group_id', id)
      .orderBy(['u.first_name', 'u.last_name'])
      .select<{ uuid: string; first_name: string; last_name: string; email: string; dept: string | null }[]>(
        'u.uuid',
        'u.first_name',
        'u.last_name',
        'u.email',
        'd.name as dept',
      );
    return {
      ...group,
      members: members.map((m) => ({
        uuid: m.uuid,
        displayName: `${m.first_name} ${m.last_name}`,
        email: m.email,
        department: m.dept,
      })),
    };
  }

  private assertCanManage(actor: Principal, departmentId: number | null): void {
    const allowed =
      adminScope(actor, 'admin.users.manage')?.scope === 'company' ||
      (departmentId !== null &&
        canAdministerDepartment(actor, 'admin.department_members.manage', departmentId));
    if (!allowed) throw forbidden();
  }

  private async row(id: number): Promise<GroupRow> {
    const row = await this.db<GroupRow>('user_groups')
      .where({ id })
      .first('id', 'name', 'description', 'department_id');
    if (!row) throw notFound('GROUP_NOT_FOUND', 'Group not found');
    return row;
  }

  private async assertNameFree(name: string, exceptId?: number) {
    const q = this.db('user_groups').where({ name });
    if (exceptId) q.whereNot({ id: exceptId });
    if (await q.first('id')) throw conflict('GROUP_EXISTS', 'A group with this name already exists');
  }

  async create(
    actor: Principal,
    input: { name: string; description?: string | null; departmentId?: number | null },
    meta: RequestMeta,
  ): Promise<GroupDetailDto> {
    const departmentId = input.departmentId ?? null;
    this.assertCanManage(actor, departmentId);
    if (departmentId !== null && !(await this.db('departments').where({ id: departmentId }).first('id'))) {
      throw badRequest('UNKNOWN_DEPARTMENT', 'Department not found');
    }
    await this.assertNameFree(input.name);
    const [id] = await this.db('user_groups').insert({
      name: input.name,
      description: input.description ?? null,
      department_id: departmentId,
      created_by: actor.userId,
    });
    await this.ctx.audit.record({
      actorId: actor.userId,
      action: 'group.created',
      entityType: 'group',
      entityId: id,
      entityLabel: input.name,
      departmentId,
      ...meta,
    });
    return this.get(id!);
  }

  async update(
    actor: Principal,
    id: number,
    patch: { name?: string; description?: string | null },
    meta: RequestMeta,
  ): Promise<GroupDetailDto> {
    const group = await this.row(id);
    this.assertCanManage(actor, group.department_id);
    const changes: Record<string, unknown> = {};
    if (patch.name !== undefined && patch.name !== group.name) {
      await this.assertNameFree(patch.name, id);
      changes.name = patch.name;
    }
    if (patch.description !== undefined) changes.description = patch.description;
    if (Object.keys(changes).length) {
      await this.db('user_groups').where({ id }).update(changes);
      await this.ctx.audit.record({
        actorId: actor.userId,
        action: 'group.updated',
        entityType: 'group',
        entityId: id,
        entityLabel: group.name,
        departmentId: group.department_id,
        details: { before: { name: group.name, description: group.description }, after: changes },
        ...meta,
      });
    }
    return this.get(id);
  }

  async remove(actor: Principal, id: number, meta: RequestMeta): Promise<void> {
    const group = await this.row(id);
    this.assertCanManage(actor, group.department_id);
    const [acl, shares] = await Promise.all([
      this.db('document_permissions').where({ principal_group_id: id }).first('id'),
      this.db('document_shares').where({ target_group_id: id }).whereNull('revoked_at').first('id'),
    ]);
    if (acl || shares) {
      throw conflict('GROUP_IN_USE', 'This group is used in permissions or shares. Remove those first.');
    }
    await this.db.transaction(async (trx) => {
      await trx('user_group_members').where({ group_id: id }).delete();
      await trx('user_groups').where({ id }).delete();
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'group.deleted',
          entityType: 'group',
          entityId: id,
          entityLabel: group.name,
          departmentId: group.department_id,
          ...meta,
        },
        trx,
      );
    });
  }

  async addMember(
    actor: Principal,
    id: number,
    userUuid: string,
    meta: RequestMeta,
  ): Promise<GroupDetailDto> {
    const group = await this.row(id);
    this.assertCanManage(actor, group.department_id);
    const user = await findUserByUuid(this.db, userUuid);
    if (!user || user.status === 'deactivated') throw notFound('USER_NOT_FOUND', 'User not found');
    const inserted = await this.db.raw(
      'INSERT IGNORE INTO user_group_members (group_id, user_id, added_by) VALUES (?, ?, ?)',
      [id, user.id, actor.userId],
    );
    if ((inserted as [{ affectedRows: number }])[0].affectedRows) {
      await this.ctx.audit.record({
        actorId: actor.userId,
        action: 'group.member_added',
        entityType: 'group',
        entityId: id,
        entityLabel: group.name,
        departmentId: group.department_id,
        details: { userId: user.id, email: user.email },
        ...meta,
      });
    }
    return this.get(id);
  }

  async removeMember(
    actor: Principal,
    id: number,
    userUuid: string,
    meta: RequestMeta,
  ): Promise<GroupDetailDto> {
    const group = await this.row(id);
    this.assertCanManage(actor, group.department_id);
    const user = await findUserByUuid(this.db, userUuid);
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    const removed = await this.db('user_group_members').where({ group_id: id, user_id: user.id }).delete();
    if (removed) {
      await this.ctx.audit.record({
        actorId: actor.userId,
        action: 'group.member_removed',
        entityType: 'group',
        entityId: id,
        entityLabel: group.name,
        departmentId: group.department_id,
        details: { userId: user.id, email: user.email },
        ...meta,
      });
    }
    return this.get(id);
  }
}
