import type { PermissionCode, PermissionScope, RoleCode } from '@dmcs/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPatch, apiPost, apiRequest } from './client';

export type UserStatus = 'pending' | 'active' | 'locked' | 'deactivated';

export interface DepartmentRef {
  id: number;
  code: string;
  name: string;
}

export interface UserSummary {
  uuid: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  jobTitle: string | null;
  department: DepartmentRef | null;
}

export interface RoleAssignment {
  code: RoleCode;
  name: string;
  departmentId: number | null;
}

export interface AdminUser extends UserSummary {
  employeeId: string;
  phone: string | null;
  status: UserStatus;
  roles: RoleAssignment[];
  mfaEnabled: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Department extends DepartmentRef {
  description: string | null;
  isActive: boolean;
  storageQuotaBytes: number | null;
  head: { uuid: string; displayName: string } | null;
  memberCount: number;
}

export interface Member {
  uuid: string;
  email: string;
  displayName: string;
  jobTitle: string | null;
  status: string;
  roles: RoleAssignment[];
}

export interface Group {
  id: number;
  name: string;
  description: string | null;
  department: DepartmentRef | null;
  memberCount: number;
}

export interface GroupDetail extends Group {
  members: { uuid: string; displayName: string; email: string; department: string | null }[];
}

export interface Role {
  code: RoleCode;
  name: string;
  description: string | null;
  rankLevel: number;
  isSystem: boolean;
  permissions: Partial<Record<PermissionCode, PermissionScope>>;
  userCount: number;
}

export interface UserQuery {
  q?: string;
  status?: UserStatus | '';
  departmentId?: number | '';
  limit?: number;
  offset?: number;
}

function qs(params: Record<string, string | number | undefined>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
}

export const adminKeys = {
  users: ['admin', 'users'] as const,
  user: (uuid: string) => ['admin', 'users', uuid] as const,
  departments: ['departments'] as const,
  members: (id: number) => ['departments', id, 'members'] as const,
  groups: ['groups'] as const,
  group: (id: number) => ['groups', id] as const,
  roles: ['roles'] as const,
};

export function useUsers(query: UserQuery) {
  return useQuery({
    queryKey: [...adminKeys.users, query],
    queryFn: ({ signal }) =>
      apiGet<{ data: AdminUser[]; total: number }>(
        `/users${qs({ q: query.q, status: query.status, departmentId: query.departmentId, limit: query.limit, offset: query.offset })}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
  });
}

/** Directory search for pickers (works for every signed-in user). */
export function searchUsers(q: string, signal?: AbortSignal) {
  return apiGet<{ data: UserSummary[]; total: number }>(`/users${qs({ q, limit: 8 })}`, { signal });
}

export const useUser = (uuid: string) =>
  useQuery({
    queryKey: adminKeys.user(uuid),
    queryFn: ({ signal }) => apiGet<AdminUser>(`/users/${uuid}`, { signal }),
  });

export const useDepartments = () =>
  useQuery({
    queryKey: adminKeys.departments,
    queryFn: ({ signal }) => apiGet<{ data: Department[] }>('/departments', { signal }),
    select: (r) => r.data,
  });

export const useMembers = (id: number, enabled = true) =>
  useQuery({
    queryKey: adminKeys.members(id),
    queryFn: ({ signal }) => apiGet<{ data: Member[] }>(`/departments/${id}/members`, { signal }),
    select: (r) => r.data,
    enabled,
  });

export const useGroups = () =>
  useQuery({
    queryKey: adminKeys.groups,
    queryFn: ({ signal }) => apiGet<{ data: Group[] }>('/groups', { signal }),
    select: (r) => r.data,
  });

export const useGroup = (id: number) =>
  useQuery({
    queryKey: adminKeys.group(id),
    queryFn: ({ signal }) => apiGet<GroupDetail>(`/groups/${id}`, { signal }),
  });

export const useRoles = () =>
  useQuery({
    queryKey: adminKeys.roles,
    queryFn: ({ signal }) => apiGet<{ data: Role[] }>('/roles', { signal }),
    select: (r) => r.data,
  });

/** Mutation that refreshes the given query families afterwards. */
export function useAdminMutation<TVars, TResult = unknown>(
  fn: (vars: TVars) => Promise<TResult>,
  invalidate: readonly (readonly unknown[])[],
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  });
}

export const adminApi = {
  createUser: (body: unknown) => apiPost<AdminUser>('/users', body),
  updateUser: (uuid: string, body: unknown) => apiPatch<AdminUser>(`/users/${uuid}`, body),
  setRoles: (uuid: string, roles: { roleCode: RoleCode; departmentId: number | null }[]) =>
    apiRequest<AdminUser>('PUT', `/users/${uuid}/roles`, { body: { roles } }),
  setPassword: (uuid: string, body: { password: string; mustChangePassword: boolean }) =>
    apiPost<AdminUser>(`/users/${uuid}/password`, body),
  userAction: (uuid: string, action: 'activate' | 'deactivate' | 'unlock' | 'reset-mfa') =>
    apiPost<AdminUser | undefined>(`/users/${uuid}/${action}`),
  createDepartment: (body: unknown) => apiPost<Department>('/departments', body),
  updateDepartment: (id: number, body: unknown) => apiPatch<Department>(`/departments/${id}`, body),
  addMember: (id: number, userUuid: string, roleCode: 'employee' | 'viewer') =>
    apiPost<{ data: Member[] }>(`/departments/${id}/members`, { userUuid, roleCode }),
  removeMember: (id: number, userUuid: string) =>
    apiDelete<{ data: Member[] }>(`/departments/${id}/members/${userUuid}`),
  createGroup: (body: unknown) => apiPost<GroupDetail>('/groups', body),
  updateGroup: (id: number, body: unknown) => apiPatch<GroupDetail>(`/groups/${id}`, body),
  deleteGroup: (id: number) => apiDelete(`/groups/${id}`),
  addGroupMember: (id: number, userUuid: string) =>
    apiPost<GroupDetail>(`/groups/${id}/members`, { userUuid }),
  removeGroupMember: (id: number, userUuid: string) =>
    apiDelete<GroupDetail>(`/groups/${id}/members/${userUuid}`),
  setRolePermissions: (code: RoleCode, permissions: Partial<Record<PermissionCode, PermissionScope>>) =>
    apiRequest<Role>('PUT', `/roles/${code}/permissions`, { body: { permissions } }),
};
