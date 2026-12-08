import type { DocumentPermission, FileKind } from '@dmcs/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { endSession, getAccessToken, refreshSession } from '../auth/session';
import { apiDelete, apiGet, apiPatch, apiPost, ApiError } from './client';

export type LibraryType = 'personal' | 'department' | 'company';
export type ItemAction = DocumentPermission | 'document.restore';

export interface UserRef {
  uuid: string;
  displayName: string;
}
export interface DepartmentRef {
  id: number;
  code: string;
  name: string;
}

export interface FolderItem {
  kind: 'folder';
  uuid: string;
  name: string;
  library: LibraryType;
  department: DepartmentRef | null;
  owner: UserRef | null;
  description: string | null;
  isRoot: boolean;
  isConfidential: boolean;
  inheritPermissions: boolean;
  isFavourite: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  effectivePermissions: ItemAction[];
}

export interface DocumentItem {
  kind: 'document';
  uuid: string;
  name: string;
  extension: string;
  fileKind: FileKind;
  mimeType: string;
  sizeBytes: number;
  versionCount: number;
  currentVersion: number | null;
  description: string | null;
  category: { id: number; name: string } | null;
  tags: string[];
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | 'archived';
  isLocked: boolean;
  lockReason: string | null;
  owner: UserRef | null;
  lastModifiedBy: UserRef | null;
  lastModifiedAt: string | null;
  createdAt: string;
  folderUuid: string;
  library: LibraryType;
  department: DepartmentRef | null;
  isFavourite: boolean;
  deletedAt: string | null;
  purgeAfter: string | null;
  effectivePermissions: ItemAction[];
}

export type LibraryItem = FolderItem | DocumentItem;

export interface Library {
  type: LibraryType;
  name: string;
  root: FolderItem;
}

export interface FolderDetail {
  folder: FolderItem;
  breadcrumb: { uuid: string; name: string }[];
}

export interface FolderChildren {
  folders: FolderItem[];
  documents: DocumentItem[];
  totalDocuments: number;
}

export interface Version {
  id: number;
  versionNumber: number;
  sizeBytes: number;
  sha256: string;
  source: 'upload' | 'onlyoffice' | 'restore' | 'copy';
  restoredFromVersion: number | null;
  changeDescription: string | null;
  originalFilename: string;
  modifiedBy: UserRef | null;
  contributors: UserRef[];
  createdAt: string;
  isCurrent: boolean;
  approved: boolean;
}

export interface RecycleItem {
  kind: 'document' | 'folder';
  item: LibraryItem;
  originalLocation: string;
  deletedBy: string | null;
  deletedAt: string;
  purgeAfter: string;
}

export interface SearchResult {
  documents: DocumentItem[];
  folders: FolderItem[];
  total: number;
}

export interface UploadResult {
  name: string;
  status: 'uploaded' | 'versioned' | 'rejected';
  code?: string;
  message?: string;
  document?: DocumentItem;
}

export type SortKey = 'name' | 'modifiedAt' | 'size' | 'owner' | 'type';

export const can = (item: { effectivePermissions: ItemAction[] }, action: ItemAction) =>
  item.effectivePermissions.includes(action);

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const libraryKeys = {
  all: ['library'] as const,
  libraries: ['library', 'libraries'] as const,
  folder: (uuid: string) => ['library', 'folder', uuid] as const,
  children: (uuid: string) => ['library', 'children', uuid] as const,
  document: (uuid: string) => ['library', 'document', uuid] as const,
  versions: (uuid: string) => ['library', 'versions', uuid] as const,
  recent: ['library', 'recent'] as const,
  favourites: ['library', 'favourites'] as const,
  myDocuments: ['library', 'my-documents'] as const,
  recycleBin: ['library', 'recycle-bin'] as const,
  search: (params: string) => ['library', 'search', params] as const,
};

export const useLibraries = () =>
  useQuery({
    queryKey: libraryKeys.libraries,
    queryFn: () => apiGet<Library[]>('/libraries'),
    staleTime: 60_000,
  });

export const useFolder = (uuid: string | undefined) =>
  useQuery({
    queryKey: libraryKeys.folder(uuid ?? ''),
    queryFn: () => apiGet<FolderDetail>(`/folders/${uuid}`),
    enabled: Boolean(uuid),
    retry: (count, err) => !(err instanceof ApiError && [403, 404].includes(err.status)) && count < 2,
  });

export const useChildren = (uuid: string | undefined, sort: SortKey, order: 'asc' | 'desc') =>
  useQuery({
    queryKey: [...libraryKeys.children(uuid ?? ''), sort, order],
    queryFn: () => apiGet<FolderChildren>(`/folders/${uuid}/children?sort=${sort}&order=${order}&limit=500`),
    enabled: Boolean(uuid),
    placeholderData: keepPreviousData,
    retry: (count, err) => !(err instanceof ApiError && [403, 404].includes(err.status)) && count < 2,
  });

export const useDocument = (uuid: string | undefined) =>
  useQuery({
    queryKey: libraryKeys.document(uuid ?? ''),
    queryFn: () => apiGet<DocumentItem>(`/documents/${uuid}`),
    enabled: Boolean(uuid),
  });

export const useVersions = (uuid: string | undefined) =>
  useQuery({
    queryKey: libraryKeys.versions(uuid ?? ''),
    queryFn: () => apiGet<Version[]>(`/documents/${uuid}/versions`),
    enabled: Boolean(uuid),
  });

export const useRecent = () =>
  useQuery({ queryKey: libraryKeys.recent, queryFn: () => apiGet<DocumentItem[]>('/views/recent') });

export const useFavourites = () =>
  useQuery({
    queryKey: libraryKeys.favourites,
    queryFn: () => apiGet<{ folders: FolderItem[]; documents: DocumentItem[] }>('/views/favourites'),
  });

export const useRecycleBin = () =>
  useQuery({ queryKey: libraryKeys.recycleBin, queryFn: () => apiGet<RecycleItem[]>('/recycle-bin') });

export const useSearch = (params: URLSearchParams) => {
  const qs = params.toString();
  return useQuery({
    queryKey: libraryKeys.search(qs),
    queryFn: () => apiGet<SearchResult>(`/search?${qs}`),
    enabled: Boolean(params.get('q') || params.get('type') || params.get('tag')),
    placeholderData: keepPreviousData,
  });
};

export const useCategories = () =>
  useQuery({
    queryKey: ['library', 'categories'],
    queryFn: () => apiGet<{ id: number; name: string }[]>('/categories'),
    staleTime: 300_000,
  });

export const searchTags = (q: string) => apiGet<string[]>(`/tags?q=${encodeURIComponent(q)}`);

/** Runs a library mutation and refreshes every library view afterwards. */
export function useLibraryMutation<TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  });
}

export const libraryApi = {
  createFolder: (parentUuid: string, name: string) => apiPost<FolderItem>('/folders', { parentUuid, name }),
  updateFolder: (uuid: string, body: Partial<Pick<FolderItem, 'name' | 'description'>>) =>
    apiPatch<FolderItem>(`/folders/${uuid}`, body),
  updateDocument: (
    uuid: string,
    body: { name?: string; description?: string | null; categoryId?: number | null; tags?: string[] },
  ) => apiPatch<DocumentItem>(`/documents/${uuid}`, body),
  move: (item: LibraryItem, targetFolderUuid: string) =>
    apiPost<LibraryItem>(`/${item.kind}s/${item.uuid}/move`, { targetFolderUuid }),
  copy: (item: LibraryItem, targetFolderUuid: string) =>
    apiPost<LibraryItem>(`/${item.kind}s/${item.uuid}/copy`, { targetFolderUuid }),
  remove: (item: Pick<LibraryItem, 'kind' | 'uuid'>) => apiDelete<void>(`/${item.kind}s/${item.uuid}`),
  favourite: (item: Pick<LibraryItem, 'kind' | 'uuid'>, on: boolean) =>
    on
      ? apiPost<void>(`/favourites/${item.kind}/${item.uuid}`)
      : apiDelete<void>(`/favourites/${item.kind}/${item.uuid}`),
  restore: (kind: 'document' | 'folder', uuid: string) =>
    apiPost<void>(`/recycle-bin/${kind}/${uuid}/restore`),
  purge: (kind: 'document' | 'folder', uuid: string) => apiDelete<void>(`/recycle-bin/${kind}/${uuid}`),
  restoreVersion: (uuid: string, versionId: number) =>
    apiPost<DocumentItem>(`/documents/${uuid}/versions/${versionId}/restore`, {}),
};

// ---------------------------------------------------------------------------
// Files: signed links and uploads
// ---------------------------------------------------------------------------

/** A short-lived signed URL usable in <a>, <img> and <iframe> without an Authorization header. */
export async function fileLink(
  uuid: string,
  opts: { inline?: boolean; versionId?: number } = {},
): Promise<string> {
  const qs = new URLSearchParams({ inline: String(Boolean(opts.inline)) });
  if (opts.versionId) qs.set('versionId', String(opts.versionId));
  const { url } = await apiGet<{ url: string }>(`/documents/${uuid}/download-link?${qs}`);
  return url;
}

export async function downloadDocument(uuid: string, versionId?: number): Promise<void> {
  const url = await fileLink(uuid, { versionId });
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function sendMultipart(
  url: string,
  form: FormData,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    const token = getAccessToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = undefined;
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Upload failed: cannot reach the server.'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
}

/** Multipart POST with progress, refreshing an expired access token once. */
async function uploadRequest<T>(
  url: string,
  form: () => FormData,
  onProgress: (f: number) => void,
  signal?: AbortSignal,
) {
  let res = await sendMultipart(url, form(), onProgress, signal);
  const code = (res.body as { error?: { code?: string } })?.error?.code;
  if (res.status === 401 && code === 'TOKEN_EXPIRED') {
    if (!(await refreshSession())) {
      endSession();
    } else {
      onProgress(0);
      res = await sendMultipart(url, form(), onProgress, signal);
    }
  }
  if (res.status >= 200 && res.status < 300) return res.body as T;
  const error = (res.body as { error?: { code: string; message: string; requestId?: string } })?.error;
  throw new ApiError(
    res.status,
    error?.code ?? 'HTTP_ERROR',
    error?.message ?? `Upload failed (${res.status})`,
    error?.requestId,
  );
}

export async function uploadFile(
  folderUuid: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<UploadResult> {
  const { results } = await uploadRequest<{ results: UploadResult[] }>(
    `/api/v1/documents/upload?folderUuid=${folderUuid}&conflict=rename`,
    () => {
      const form = new FormData();
      form.append('files', file, file.name);
      return form;
    },
    onProgress,
    signal,
  );
  return (
    results[0] ?? { name: file.name, status: 'rejected', message: 'The server did not process the file' }
  );
}

export async function uploadNewVersion(
  uuid: string,
  file: File,
  changeDescription: string,
  onProgress: (fraction: number) => void,
): Promise<DocumentItem> {
  const qs = changeDescription ? `?changeDescription=${encodeURIComponent(changeDescription)}` : '';
  return uploadRequest<DocumentItem>(
    `/api/v1/documents/${uuid}/versions${qs}`,
    () => {
      const form = new FormData();
      form.append('file', file, file.name);
      return form;
    },
    onProgress,
  );
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : '—');
export const formatDateTime = (iso: string | null) => (iso ? dateTimeFmt.format(new Date(iso)) : '—');

export const PREVIEWABLE: readonly FileKind[] = ['pdf', 'image', 'text'];
