import { ROLES, type RoleCode } from '@dmcs/shared';
import type { AdminUser, UserStatus } from '../../api/admin';
import type { BadgeTone } from '../../components/ui/Badge';

export const STATUS_LABELS: Record<UserStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'No password yet', tone: 'warning' },
  active: { label: 'Active', tone: 'success' },
  locked: { label: 'Locked', tone: 'danger' },
  deactivated: { label: 'Deactivated', tone: 'neutral' },
};

export function statusOf(u: Pick<AdminUser, 'status' | 'lockedUntil'>) {
  return u.status === 'active' && u.lockedUntil ? STATUS_LABELS.locked : STATUS_LABELS[u.status];
}

/** Roles an administrator may hand out (strictly below their own rank; Super Admins: all). */
export function assignableRoles(myRoles: readonly { code: RoleCode }[]) {
  if (myRoles.some((r) => r.code === 'super_admin')) return ROLES;
  const mine = Math.max(0, ...myRoles.map((r) => ROLES.find((x) => x.code === r.code)?.rankLevel ?? 0));
  return ROLES.filter((r) => r.rankLevel < mine);
}
