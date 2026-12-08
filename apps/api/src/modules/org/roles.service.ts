import { PERMISSION_CODES, type PermissionCode, type PermissionScope, type RoleCode } from '@dmcs/shared';
import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import type { Principal } from '../rbac/principal.js';

export interface RoleDto {
  code: RoleCode;
  name: string;
  description: string | null;
  rankLevel: number;
  isSystem: boolean;
  permissions: Partial<Record<PermissionCode, PermissionScope>>;
  userCount: number;
}

export class RolesService {
  constructor(private readonly ctx: AppContext) {}

  private get db(): Knex {
    return this.ctx.db;
  }

  async list(): Promise<RoleDto[]> {
    const [roles, grants] = await Promise.all([
      this.db('roles as r')
        .select<
          {
            id: number;
            code: RoleCode;
            name: string;
            description: string | null;
            rank_level: number;
            is_system: number;
            user_count: number;
          }[]
        >(
          'r.id',
          'r.code',
          'r.name',
          'r.description',
          'r.rank_level',
          'r.is_system',
          this.db('user_roles as ur')
            .countDistinct('ur.user_id')
            .whereRaw('ur.role_id = r.id')
            .as('user_count'),
        )
        .orderBy('r.rank_level', 'desc'),
      this.db('role_permissions as rp')
        .join('permissions as p', 'p.id', 'rp.permission_id')
        .select<{ role_id: number; code: PermissionCode; scope: PermissionScope }[]>(
          'rp.role_id',
          'p.code',
          'rp.scope',
        ),
    ]);
    return roles.map((r) => ({
      code: r.code,
      name: r.name,
      description: r.description,
      rankLevel: r.rank_level,
      isSystem: Boolean(r.is_system),
      permissions: Object.fromEntries(grants.filter((g) => g.role_id === r.id).map((g) => [g.code, g.scope])),
      userCount: Number(r.user_count),
    }));
  }

  /**
   * Replaces a role's permission set. The Super Administrator role is fixed so the system can
   * never be locked out of its own administration.
   */
  async setPermissions(
    actor: Principal,
    code: RoleCode,
    permissions: Partial<Record<PermissionCode, PermissionScope>>,
    meta: RequestMeta,
  ): Promise<RoleDto> {
    if (code === 'super_admin')
      throw conflict('ROLE_LOCKED', 'The Super Administrator role always has every permission');
    const role = await this.db('roles').where({ code }).first<{ id: number } | undefined>('id');
    if (!role) throw notFound('ROLE_NOT_FOUND', 'Role not found');
    const before = (await this.list()).find((r) => r.code === code)!.permissions;
    const permRows = await this.db('permissions').select<{ id: number; code: PermissionCode }[]>(
      'id',
      'code',
    );
    const idByCode = new Map(permRows.map((p) => [p.code, p.id]));
    const entries = Object.entries(permissions).filter((e): e is [PermissionCode, PermissionScope] =>
      PERMISSION_CODES.includes(e[0] as PermissionCode),
    );
    // The reference seed fills roles that have no grants, so an empty set would not survive a redeploy.
    if (!entries.length) throw badRequest('ROLE_EMPTY', 'A role needs at least one permission');
    await this.db.transaction(async (trx) => {
      await trx('role_permissions').where({ role_id: role.id }).delete();
      await trx('role_permissions').insert(
        entries.map(([perm, scope]) => ({ role_id: role.id, permission_id: idByCode.get(perm)!, scope })),
      );
      await this.ctx.audit.record(
        {
          actorId: actor.userId,
          action: 'role.permissions_changed',
          entityType: 'role',
          entityId: role.id,
          entityLabel: code,
          details: { before, after: Object.fromEntries(entries) },
          ...meta,
        },
        trx,
      );
    });
    return (await this.list()).find((r) => r.code === code)!;
  }
}
