import {
  DOCUMENT_PERMISSIONS,
  type DocumentPermission,
  type PermissionCode,
  type PermissionScope,
  type RoleCode,
  ROLES,
} from '@dmcs/shared';
import type { Knex } from 'knex';

export interface RoleGrant {
  permission: PermissionCode;
  scope: PermissionScope;
  role: RoleCode;
  /** Department this grant is scoped to (user_roles.department_id, else the primary department). */
  departmentId: number | null;
}

/** Everything the policy engine needs to know about the acting user, loaded once per request. */
export interface Principal {
  userId: number;
  active: boolean;
  primaryDepartmentId: number | null;
  /** Primary department plus every department the user holds a scoped role in. */
  departmentIds: ReadonlySet<number>;
  roles: readonly { code: RoleCode; roleId: number; rank: number; departmentId: number | null }[];
  roleIds: ReadonlySet<number>;
  groupIds: ReadonlySet<number>;
  grants: readonly RoleGrant[];
  maxRank: number;
}

const DOC_PERMS = new Set<string>(DOCUMENT_PERMISSIONS);
export const isDocumentPermission = (code: string): code is DocumentPermission => DOC_PERMS.has(code);

export const hasRole = (p: Principal, code: RoleCode) => p.roles.some((r) => r.code === code);
export const isSuperAdmin = (p: Principal) => hasRole(p, 'super_admin');

export async function loadPrincipal(db: Knex, userId: number): Promise<Principal> {
  const user = await db('users')
    .where({ id: userId })
    .first<{ id: number; status: string; department_id: number | null } | undefined>(
      'id',
      'status',
      'department_id',
    );
  if (!user) throw new Error(`User ${userId} not found`);

  const [roleRows, grantRows, groupRows] = await Promise.all([
    db('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where('ur.user_id', userId)
      .select<{ code: RoleCode; role_id: number; rank_level: number; department_id: number | null }[]>(
        'r.code',
        'r.id as role_id',
        'r.rank_level',
        'ur.department_id',
      ),
    db('user_roles as ur')
      .join('roles as r', 'r.id', 'ur.role_id')
      .join('role_permissions as rp', 'rp.role_id', 'ur.role_id')
      .join('permissions as p', 'p.id', 'rp.permission_id')
      .where('ur.user_id', userId)
      .select<
        { code: PermissionCode; scope: PermissionScope; role: RoleCode; department_id: number | null }[]
      >('p.code', 'rp.scope', 'r.code as role', 'ur.department_id'),
    db('user_group_members').where({ user_id: userId }).select<{ group_id: number }[]>('group_id'),
  ]);

  const departmentIds = new Set<number>();
  if (user.department_id !== null) departmentIds.add(user.department_id);
  for (const r of roleRows) if (r.department_id !== null) departmentIds.add(r.department_id);

  return {
    userId: user.id,
    active: user.status === 'active',
    primaryDepartmentId: user.department_id,
    departmentIds,
    roles: roleRows.map((r) => ({
      code: r.code,
      roleId: r.role_id,
      rank: r.rank_level,
      departmentId: r.department_id,
    })),
    roleIds: new Set(roleRows.map((r) => r.role_id)),
    groupIds: new Set(groupRows.map((g) => g.group_id)),
    grants: grantRows.map((g) => ({
      permission: g.code,
      scope: g.scope,
      role: g.role,
      departmentId: g.department_id ?? user.department_id,
    })),
    maxRank: roleRows.reduce((max, r) => Math.max(max, r.rank_level), 0),
  };
}

const SCOPE_RANK: Record<PermissionScope, number> = { own: 1, department: 2, company: 3 };

/**
 * Administrative permission check. Returns the broadest scope the principal holds for `code`
 * and, for department scope, the departments it covers. `null` when not granted at all.
 */
export function adminScope(
  p: Principal,
  code: PermissionCode,
): { scope: PermissionScope; departmentIds: ReadonlySet<number> } | null {
  if (!p.active) return null;
  let best: PermissionScope | null = null;
  const departments = new Set<number>();
  for (const g of p.grants) {
    if (g.permission !== code) continue;
    if (!best || SCOPE_RANK[g.scope] > SCOPE_RANK[best]) best = g.scope;
    if (g.scope === 'department' && g.departmentId !== null) departments.add(g.departmentId);
  }
  return best ? { scope: best, departmentIds: departments } : null;
}

/** True when the principal may administer department `departmentId` for `code`. */
export function canAdministerDepartment(p: Principal, code: PermissionCode, departmentId: number): boolean {
  const s = adminScope(p, code);
  return Boolean(s && (s.scope === 'company' || s.departmentIds.has(departmentId)));
}

export const ROLE_RANK: Record<RoleCode, number> = Object.fromEntries(
  ROLES.map((r) => [r.code, r.rankLevel]),
) as Record<RoleCode, number>;
