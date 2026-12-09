/**
 * Single source of truth for roles, permissions and the default role matrix.
 * Mirrors docs/03-roles-and-permissions.md. The API seed writes this into
 * roles / permissions / role_permissions; the web app uses the codes for UI gating.
 */

export const ROLE_CODES = [
  'super_admin',
  'company_admin',
  'dept_head',
  'dept_admin',
  'employee',
  'viewer',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

export interface RoleDefinition {
  code: RoleCode;
  name: string;
  rankLevel: number;
  description: string;
}

export const ROLES: readonly RoleDefinition[] = [
  {
    code: 'super_admin',
    name: 'Super Administrator',
    rankLevel: 100,
    description: 'Full system control incl. settings, backups and role definitions',
  },
  {
    code: 'company_admin',
    name: 'Company Administrator',
    rankLevel: 80,
    description: 'Manages users, departments and workflows; documents in their own department only',
  },
  {
    code: 'dept_head',
    name: 'Department Head',
    rankLevel: 60,
    description: 'Leads a department; full content control and approvals in it',
  },
  {
    code: 'dept_admin',
    name: 'Department Administrator',
    rankLevel: 50,
    description: 'Manages a department library, members and permissions',
  },
  {
    code: 'employee',
    name: 'Employee',
    rankLevel: 20,
    description: 'Contributes to their department library and own documents',
  },
  { code: 'viewer', name: 'Viewer', rankLevel: 10, description: 'Read-only access' },
];

export const DOCUMENT_PERMISSIONS = [
  'document.view',
  'document.upload',
  'document.edit',
  'document.download',
  'document.delete',
  'document.rename',
  'document.move',
  'document.share',
  'document.approve',
  'document.manage_permissions',
  'document.restore_version',
] as const;

export const SHARING_PERMISSIONS = ['sharing.external'] as const;

export const ADMIN_PERMISSIONS = [
  'admin.users.manage',
  'admin.department_members.manage',
  'admin.departments.manage',
  'admin.roles.manage',
  'admin.workflows.manage',
  'admin.retention.manage',
  'admin.audit.view',
  'admin.storage.view',
  'admin.backups.view',
  'admin.backups.manage',
  'admin.settings.manage',
] as const;

export const PERMISSION_CODES = [
  ...DOCUMENT_PERMISSIONS,
  ...SHARING_PERMISSIONS,
  ...ADMIN_PERMISSIONS,
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];
export type DocumentPermission = (typeof DOCUMENT_PERMISSIONS)[number];

export type PermissionCategory = 'document' | 'sharing' | 'admin';

export const PERMISSION_LABELS: Record<PermissionCode, string> = {
  'document.view': 'View',
  'document.upload': 'Upload / create',
  'document.edit': 'Edit',
  'document.download': 'Download',
  'document.delete': 'Delete',
  'document.rename': 'Rename',
  'document.move': 'Move / copy',
  'document.share': 'Share',
  'document.approve': 'Approve',
  'document.manage_permissions': 'Manage permissions',
  'document.restore_version': 'Restore previous versions',
  'sharing.external': 'Create external share links',
  'admin.users.manage': 'Create / deactivate users, assign roles',
  'admin.department_members.manage': 'Manage members of own department',
  'admin.departments.manage': 'Create / edit departments, assign heads',
  'admin.roles.manage': 'Edit role permission sets',
  'admin.workflows.manage': 'Configure approval workflows',
  'admin.retention.manage': 'Configure retention policies',
  'admin.audit.view': 'View activity logs',
  'admin.storage.view': 'View storage and usage statistics',
  'admin.backups.view': 'View backup reports',
  'admin.backups.manage': 'Configure backup schedules',
  'admin.settings.manage': 'Manage system settings',
};

export function permissionCategory(code: PermissionCode): PermissionCategory {
  return code.split('.')[0] as PermissionCategory;
}

export const PERMISSION_SCOPES = ['own', 'department', 'company'] as const;
export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

export type RolePermissionMatrix = Record<RoleCode, Partial<Record<PermissionCode, PermissionScope>>>;

function allWith(
  codes: readonly PermissionCode[],
  scope: PermissionScope,
): Partial<Record<PermissionCode, PermissionScope>> {
  return Object.fromEntries(codes.map((c) => [c, scope]));
}

const companyAdminExcluded: PermissionCode[] = [
  'admin.roles.manage',
  'admin.backups.manage',
  'admin.settings.manage',
  'sharing.external',
];

/** Default role → permission → scope matrix (docs/03 §2–3). */
export const DEFAULT_ROLE_PERMISSIONS: RolePermissionMatrix = {
  super_admin: allWith(PERMISSION_CODES, 'company'),
  // Only Super Admin sees every department's documents; Company Admin's document access is
  // limited to their own department, while their administration rights stay company-wide.
  company_admin: {
    ...allWith(
      PERMISSION_CODES.filter((c) => !companyAdminExcluded.includes(c)),
      'company',
    ),
    ...allWith(DOCUMENT_PERMISSIONS, 'department'),
  },
  dept_head: {
    ...allWith(DOCUMENT_PERMISSIONS, 'department'),
    'admin.department_members.manage': 'department',
    'admin.audit.view': 'department',
  },
  dept_admin: {
    ...allWith(
      DOCUMENT_PERMISSIONS.filter((c) => c !== 'document.approve'),
      'department',
    ),
    'admin.department_members.manage': 'department',
  },
  employee: {
    'document.view': 'department',
    'document.upload': 'department',
    'document.edit': 'department',
    'document.download': 'department',
    'document.delete': 'own',
    'document.rename': 'own',
    'document.move': 'own',
    'document.share': 'own',
    'document.restore_version': 'own',
  },
  viewer: {
    'document.view': 'department',
  },
};

export function roleRank(code: RoleCode): number {
  const role = ROLES.find((r) => r.code === code);
  if (!role) throw new Error(`Unknown role ${code}`);
  return role.rankLevel;
}
