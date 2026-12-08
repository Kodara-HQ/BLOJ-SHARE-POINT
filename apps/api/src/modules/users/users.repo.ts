import type { PermissionCode, PermissionScope, RoleCode } from '@dmcs/shared';
import { normalizeEmployeeId } from '@dmcs/shared';
import type { Knex } from 'knex';

export type UserStatus = 'pending' | 'active' | 'locked' | 'deactivated';

export interface UserRow {
  id: number;
  uuid: string;
  employee_id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  job_title: string | null;
  phone: string | null;
  avatar_path: string | null;
  department_id: number | null;
  status: UserStatus;
  mfa_enabled: number;
  mfa_secret_enc: Buffer | null;
  mfa_pending_secret_enc: Buffer | null;
  mfa_last_used_step: number | null;
  failed_login_count: number;
  locked_until: Date | null;
  must_change_password: number;
  password_changed_at: Date | null;
  last_login_at: Date | null;
  created_at: Date;
  deactivated_at: Date | null;
}

export interface UserRoleRow {
  code: RoleCode;
  name: string;
  department_id: number | null;
}

export const findUserByEmail = (db: Knex, email: string) =>
  db<UserRow>('users').where({ email: email.trim() }).first();
export const findUserByEmployeeId = (db: Knex, employeeId: string) =>
  db<UserRow>('users')
    .where({ employee_id: normalizeEmployeeId(employeeId) })
    .first();
export const findUserById = (db: Knex, id: number) => db<UserRow>('users').where({ id }).first();
export const findUserByUuid = (db: Knex, uuid: string) => db<UserRow>('users').where({ uuid }).first();

export async function getUserRoles(db: Knex, userId: number): Promise<UserRoleRow[]> {
  return db('user_roles as ur')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where('ur.user_id', userId)
    .orderBy('r.rank_level', 'desc')
    .select<UserRoleRow[]>('r.code', 'r.name', 'ur.department_id');
}

const SCOPE_RANK: Record<PermissionScope, number> = { own: 1, department: 2, company: 3 };

/** Union of the user's role grants, keeping the broadest scope per permission. */
export async function getUserPermissions(
  db: Knex,
  userId: number,
): Promise<Partial<Record<PermissionCode, PermissionScope>>> {
  const rows = await db('user_roles as ur')
    .join('role_permissions as rp', 'rp.role_id', 'ur.role_id')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where('ur.user_id', userId)
    .select<{ code: PermissionCode; scope: PermissionScope }[]>('p.code', 'rp.scope');
  const result: Partial<Record<PermissionCode, PermissionScope>> = {};
  for (const { code, scope } of rows) {
    const current = result[code];
    if (!current || SCOPE_RANK[scope] > SCOPE_RANK[current]) result[code] = scope;
  }
  return result;
}

export interface MeDto {
  uuid: string;
  employeeId: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  jobTitle: string | null;
  phone: string | null;
  department: { id: number; code: string; name: string } | null;
  roles: { code: RoleCode; name: string; departmentId: number | null }[];
  permissions: Partial<Record<PermissionCode, PermissionScope>>;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  restrictions: string[];
}

export async function buildMe(db: Knex, user: UserRow, restrictions: string[]): Promise<MeDto> {
  const [department, roles, permissions] = await Promise.all([
    user.department_id
      ? db('departments')
          .where({ id: user.department_id })
          .first<{ id: number; code: string; name: string }>('id', 'code', 'name')
      : Promise.resolve(undefined),
    getUserRoles(db, user.id),
    getUserPermissions(db, user.id),
  ]);
  return {
    uuid: user.uuid,
    employeeId: user.employee_id,
    email: user.email,
    firstName: user.first_name,
    lastName: user.last_name,
    displayName: `${user.first_name} ${user.last_name}`,
    jobTitle: user.job_title,
    phone: user.phone,
    department: department ?? null,
    roles: roles.map((r) => ({ code: r.code, name: r.name, departmentId: r.department_id })),
    permissions,
    mfaEnabled: Boolean(user.mfa_enabled),
    lastLoginAt: user.last_login_at ? user.last_login_at.toISOString() : null,
    restrictions,
  };
}
