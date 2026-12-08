import type { PermissionCode, PermissionScope } from '@dmcs/shared';
import type { Me } from './types';

/** The broadest scope the user holds for `code` (UI gating only; the API enforces access). */
export const scopeOf = (me: Me, code: PermissionCode): PermissionScope | undefined => me.permissions[code];

export const can = (me: Me, ...anyOf: PermissionCode[]) =>
  anyOf.some((code) => me.permissions[code] !== undefined);

/** Company-wide grant (the scope user/department administration needs). */
export const canCompanyWide = (me: Me, code: PermissionCode) => me.permissions[code] === 'company';

/** Departments the user manages members of (their scoped roles), or 'all'. */
export function managedDepartments(me: Me): 'all' | number[] {
  const scope = me.permissions['admin.department_members.manage'];
  if (scope === 'company') return 'all';
  if (!scope) return [];
  const ids = me.roles
    .filter((r) => r.code === 'dept_head' || r.code === 'dept_admin')
    .map((r) => r.departmentId ?? me.department?.id)
    .filter((id): id is number => typeof id === 'number');
  return [...new Set(ids)];
}

export const ADMIN_AREA_PERMISSIONS: PermissionCode[] = [
  'admin.users.manage',
  'admin.department_members.manage',
  'admin.departments.manage',
  'admin.roles.manage',
  'admin.workflows.manage',
  'admin.retention.manage',
  'admin.audit.view',
  'admin.storage.view',
  'admin.backups.view',
  'admin.settings.manage',
];

export const canSeeAdministration = (me: Me) => can(me, ...ADMIN_AREA_PERMISSIONS);
