import type { PermissionCode, PermissionScope, RoleCode } from '@dmcs/shared';

export type Restriction = 'password_change' | 'mfa_setup';

export interface Me {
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
  restrictions: Restriction[];
}
