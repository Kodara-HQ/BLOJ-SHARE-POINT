import { can, canCompanyWide, scopeOf } from '../../auth/permissions';
import type { Me } from '../../auth/types';

export interface AdminTab {
  to: string;
  label: string;
  visible: (me: Me) => boolean;
}

export const ADMIN_TABS: readonly AdminTab[] = [
  { to: '/admin/overview', label: 'Overview', visible: (me) => can(me, 'admin.storage.view') },
  { to: '/admin/users', label: 'Users', visible: (me) => canCompanyWide(me, 'admin.users.manage') },
  {
    to: '/admin/departments',
    label: 'Departments',
    visible: (me) => can(me, 'admin.departments.manage', 'admin.department_members.manage'),
  },
  {
    to: '/admin/groups',
    label: 'Groups',
    visible: (me) => can(me, 'admin.users.manage', 'admin.department_members.manage'),
  },
  {
    to: '/admin/roles',
    label: 'Roles & permissions',
    visible: (me) => can(me, 'admin.users.manage', 'admin.roles.manage', 'admin.departments.manage'),
  },
  {
    to: '/admin/workflows',
    label: 'Approval workflows',
    visible: (me) => can(me, 'admin.workflows.manage'),
  },
  { to: '/admin/retention', label: 'Retention', visible: (me) => can(me, 'admin.retention.manage') },
  { to: '/admin/activity', label: 'Activity log', visible: (me) => can(me, 'admin.audit.view') },
  { to: '/admin/login-history', label: 'Login history', visible: (me) => can(me, 'admin.audit.view') },
  { to: '/admin/backups', label: 'Backups', visible: (me) => can(me, 'admin.backups.view') },
  {
    to: '/admin/settings',
    label: 'Settings',
    visible: (me) => scopeOf(me, 'admin.settings.manage') === 'company',
  },
];
