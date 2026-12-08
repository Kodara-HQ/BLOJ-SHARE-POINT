import type { DocumentPermission } from '@dmcs/shared';
import { useQuery } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './client';
import type { DocumentItem, FolderItem, LibraryItem } from './library';

export type PrincipalType = 'user' | 'department' | 'group' | 'role';

export interface Principal {
  type: PrincipalType;
  /** uuid (users), id (departments, groups) or code (roles). */
  key: string;
  name: string;
  detail: string | null;
}

export type PrincipalInput =
  | { type: 'user'; uuid: string }
  | { type: 'department'; id: number }
  | { type: 'group'; id: number }
  | { type: 'role'; code: string };

export const toInput = (p: Principal): PrincipalInput =>
  p.type === 'user'
    ? { type: 'user', uuid: p.key }
    : p.type === 'role'
      ? { type: 'role', code: p.key }
      : { type: p.type, id: Number(p.key) };

interface ItemRef {
  uuid: string;
  name: string;
}

export interface AclEntry {
  id: number;
  principal: Principal;
  permissions: DocumentPermission[];
  inherited: boolean;
  via: ItemRef | null;
  grantedBy: { uuid: string; displayName: string } | null;
  createdAt: string;
}

export interface Permissions {
  inheritPermissions: boolean;
  canChangeInheritance: boolean;
  entries: AclEntry[];
}

export interface Share {
  id: number;
  recipient: Principal;
  canEdit: boolean;
  canDownload: boolean;
  message: string | null;
  expiresAt: string | null;
  status: 'active' | 'expired';
  inherited: boolean;
  via: ItemRef | null;
  sharedBy: { uuid: string; displayName: string } | null;
  createdAt: string;
  canModify: boolean;
}

export interface ShareInfo {
  sharedBy: { uuid: string; displayName: string } | null;
  sharedAt: string;
  expiresAt: string | null;
  canEdit: boolean;
  canDownload: boolean;
}

export interface ExternalLink {
  id: number;
  canDownload: boolean;
  hasPassword: boolean;
  maxDownloads: number | null;
  downloadCount: number;
  expiresAt: string;
  status: 'active' | 'expired' | 'exhausted';
  createdBy: { uuid: string; displayName: string } | null;
  createdAt: string;
}

export interface SharingSettings {
  externalSharingEnabled: boolean;
  canCreateExternalLinks: boolean;
}

const plural = (kind: LibraryItem['kind']) => (kind === 'document' ? 'documents' : 'folders');

// Nested under 'library' so every library mutation refreshes them too.
export const sharingKeys = {
  settings: ['library', 'sharing', 'settings'] as const,
  shares: (uuid: string) => ['library', 'sharing', 'shares', uuid] as const,
  permissions: (uuid: string) => ['library', 'sharing', 'permissions', uuid] as const,
  links: (uuid: string) => ['library', 'sharing', 'links', uuid] as const,
  withMe: ['library', 'sharing', 'with-me'] as const,
  byMe: ['library', 'sharing', 'by-me'] as const,
};

export const useSharingSettings = () =>
  useQuery({
    queryKey: sharingKeys.settings,
    queryFn: ({ signal }) => apiGet<SharingSettings>('/sharing/settings', { signal }),
    staleTime: 60_000,
  });

export const useShares = (item: Pick<LibraryItem, 'kind' | 'uuid'>) =>
  useQuery({
    queryKey: sharingKeys.shares(item.uuid),
    queryFn: ({ signal }) =>
      apiGet<{ data: Share[] }>(`/${plural(item.kind)}/${item.uuid}/shares`, { signal }),
    select: (r) => r.data,
  });

export const usePermissions = (item: Pick<LibraryItem, 'kind' | 'uuid'>) =>
  useQuery({
    queryKey: sharingKeys.permissions(item.uuid),
    queryFn: ({ signal }) =>
      apiGet<Permissions>(`/${plural(item.kind)}/${item.uuid}/permissions`, { signal }),
  });

export const useExternalLinks = (uuid: string, enabled: boolean) =>
  useQuery({
    queryKey: sharingKeys.links(uuid),
    queryFn: ({ signal }) =>
      apiGet<{ data: ExternalLink[] }>(`/documents/${uuid}/external-links`, { signal }),
    select: (r) => r.data,
    enabled,
  });

export const useSharedWithMe = () =>
  useQuery({
    queryKey: sharingKeys.withMe,
    queryFn: ({ signal }) =>
      apiGet<{
        folders: (FolderItem & { share: ShareInfo })[];
        documents: (DocumentItem & { share: ShareInfo })[];
      }>('/views/shared-with-me', { signal }),
  });

export const useSharedByMe = () =>
  useQuery({
    queryKey: sharingKeys.byMe,
    queryFn: ({ signal }) =>
      apiGet<{ data: { item: LibraryItem; shares: Share[] }[] }>('/views/shared-by-me', { signal }),
    select: (r) => r.data,
  });

export const sharingApi = {
  share: (body: {
    targetType: LibraryItem['kind'];
    targetUuid: string;
    recipients: Exclude<PrincipalInput, { type: 'role' }>[];
    canEdit: boolean;
    canDownload: boolean;
    expiresAt: string | null;
    message: string | null;
  }) => apiPost<{ data: Share[] }>('/shares', body),
  updateShare: (id: number, body: { canEdit?: boolean; canDownload?: boolean; expiresAt?: string | null }) =>
    apiPatch<{ data: Share[] }>(`/shares/${id}`, body),
  revokeShare: (id: number) => apiDelete<void>(`/shares/${id}`),
  addPermission: (item: LibraryItem, principal: PrincipalInput, permissions: DocumentPermission[]) =>
    apiPost<Permissions>(`/${plural(item.kind)}/${item.uuid}/permissions`, { principal, permissions }),
  updatePermission: (item: LibraryItem, id: number, permissions: DocumentPermission[]) =>
    apiPatch<Permissions>(`/${plural(item.kind)}/${item.uuid}/permissions/${id}`, { permissions }),
  removePermission: (item: LibraryItem, id: number) =>
    apiDelete<Permissions>(`/${plural(item.kind)}/${item.uuid}/permissions/${id}`),
  setInheritance: (uuid: string, inherit: boolean, copyInherited: boolean) =>
    apiPut<Permissions>(`/folders/${uuid}/inheritance`, { inherit, copyInherited }),
  createLink: (body: {
    documentUuid: string;
    expiresAt: string;
    canDownload: boolean;
    password: string | null;
    maxDownloads: number | null;
  }) => apiPost<{ link: ExternalLink; url: string }>('/external-links', body),
  revokeLink: (id: number) => apiDelete<void>(`/external-links/${id}`),
};

/** The end of a date input's day, in local time, as an ISO string. */
export const endOfDay = (yyyyMmDd: string) => new Date(`${yyyyMmDd}T23:59:59`).toISOString();
export const dateInput = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
