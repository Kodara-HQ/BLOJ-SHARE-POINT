import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { getAccessToken, refreshSession } from '../auth/session';
import { ApiError, apiGet, apiPatch, apiPost, apiPut } from './client';

export type ServiceHealth = 'ok' | 'down' | 'disabled';

export interface StorageArea {
  area: string;
  label: string;
  departmentId: number | null;
  documents: number;
  inRecycleBin: number;
  currentBytes: number;
  totalBytes: number;
  quotaBytes: number | null;
}

export interface BackupSummary {
  job: BackupJob;
  target: string;
  status: BackupStatus;
  startedAt: string;
  finishedAt: string | null;
  bytes: number | null;
  message: string | null;
}

export interface AdminOverview {
  scope: 'company' | 'department';
  users: { total: number; active: number; pending: number; locked: number; deactivated: number };
  storage: { areas: StorageArea[]; totalBytes: number; currentBytes: number; documents: number };
  uploadsPerDay: { day: string; uploads: number; bytes: number }[];
  activeSessions: number;
  failedLogins24h: number;
  health: Record<'database' | 'storage' | 'malwareScanner' | 'documentServer', ServiceHealth>;
  lastBackups: BackupSummary[] | null;
}

export interface AuditEntry {
  id: number;
  action: string;
  actor: { uuid: string; displayName: string; email: string } | null;
  entityType: string | null;
  entityId: number | null;
  entityLabel: string | null;
  department: { id: number; code: string; name: string } | null;
  ip: string | null;
  userAgent: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditFilter {
  actor?: string;
  action?: string;
  department?: number;
  from?: string;
  to?: string;
}

export interface LoginEntry {
  id: number;
  /** What was typed as the sign-in name (normally an Employee ID). */
  identifier: string;
  user: { uuid: string; displayName: string } | null;
  success: boolean;
  failureReason: string | null;
  mfaUsed: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface LoginPage {
  items: LoginEntry[];
  nextCursor: number | null;
  summary: { failed24h: number; topSources: { ip: string; failures: number }[] };
}

export interface SystemSetting {
  key: string;
  value: unknown;
  defaultValue: unknown;
  description: string;
  updatedAt: string | null;
  updatedBy: { uuid: string; displayName: string } | null;
}

export interface SettingsResponse {
  settings: SystemSetting[];
  environment: {
    smtpConfigured: boolean;
    onlyofficeEnabled: boolean;
    malwareScanningEnabled: boolean;
    publicBaseUrl: string;
  };
}

export const RETENTION_ACTIONS = ['flag_for_review', 'archive', 'move_to_recycle_bin'] as const;
export type RetentionAction = (typeof RETENTION_ACTIONS)[number];
export const RETENTION_ACTION_LABEL: Record<RetentionAction, string> = {
  flag_for_review: 'Flag for review (tell the owner)',
  archive: 'Archive',
  move_to_recycle_bin: 'Move to the Recycle Bin',
};

export interface RetentionPolicyInput {
  name: string;
  departmentId: number | null;
  categoryId: number | null;
  retainDays: number;
  action: RetentionAction;
  isActive: boolean;
}

export interface RetentionPolicy extends RetentionPolicyInput {
  id: number;
  department: { id: number; code: string; name: string } | null;
  category: { id: number; name: string } | null;
  matchingDocuments: number;
  createdAt: string;
  updatedAt: string;
}

export type BackupJob = 'mysql_dump' | 'files_snapshot' | 'integrity_check' | 'restore_test';
export type BackupStatus = 'running' | 'success' | 'warning' | 'failed';
export const BACKUP_JOB_LABEL: Record<BackupJob, string> = {
  mysql_dump: 'Database dump',
  files_snapshot: 'Document files snapshot',
  integrity_check: 'Integrity check',
  restore_test: 'Restore drill',
};

export interface BackupRun extends BackupSummary {
  id: number;
  snapshotId: string | null;
}

export const opsKeys = {
  overview: ['admin', 'overview'] as const,
  audit: (f: AuditFilter) => ['admin', 'audit', f] as const,
  logins: (failed: boolean, account: string) => ['admin', 'logins', failed, account] as const,
  settings: ['admin', 'settings'] as const,
  retention: ['admin', 'retention'] as const,
  backups: (job: string) => ['admin', 'backups', job] as const,
  categories: ['categories'] as const,
};

const params = (values: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '') q.set(k, String(v));
  return q.toString();
};

export const useAdminOverview = () =>
  useQuery({
    queryKey: opsKeys.overview,
    queryFn: () => apiGet<AdminOverview>('/admin/overview'),
    refetchInterval: 60_000,
  });

export const useAuditLog = (filter: AuditFilter) =>
  useInfiniteQuery({
    queryKey: opsKeys.audit(filter),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      apiGet<{ items: AuditEntry[]; nextCursor: number | null }>(
        `/admin/audit?${params({ ...filter, limit: 50, before: pageParam || undefined })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

export const useLoginHistory = (failed: boolean, account: string) =>
  useInfiniteQuery({
    queryKey: opsKeys.logins(failed, account),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      apiGet<LoginPage>(
        `/admin/login-history?${params({
          failed: failed ? 'true' : undefined,
          account: account || undefined,
          limit: 50,
          before: pageParam || undefined,
        })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

export const useSystemSettings = () =>
  useQuery({ queryKey: opsKeys.settings, queryFn: () => apiGet<SettingsResponse>('/admin/settings') });

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: Record<string, unknown>) => apiPut<SettingsResponse>('/admin/settings', values),
    onSuccess: (data) => qc.setQueryData(opsKeys.settings, data),
  });
}

export const useRetentionPolicies = () =>
  useQuery({
    queryKey: opsKeys.retention,
    queryFn: () => apiGet<RetentionPolicy[]>('/admin/retention-policies'),
  });

export const useCategories = () =>
  useQuery({
    queryKey: opsKeys.categories,
    queryFn: () => apiGet<{ id: number; name: string }[]>('/categories'),
    staleTime: 5 * 60_000,
  });

export function useSaveRetentionPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: Partial<RetentionPolicyInput> & { id?: number }) =>
      id
        ? apiPatch<RetentionPolicy>(`/admin/retention-policies/${id}`, body)
        : apiPost<RetentionPolicy>('/admin/retention-policies', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: opsKeys.retention }),
  });
}

export const useBackups = (job: string) =>
  useQuery({
    queryKey: opsKeys.backups(job),
    queryFn: () =>
      apiGet<{ items: BackupRun[]; nextCursor: number | null; latest: BackupSummary[] }>(
        `/admin/backups?${params({ job: job || undefined, limit: 100 })}`,
      ),
  });

/** Downloads the filtered activity log as CSV (authenticated fetch → file). */
export async function downloadAuditCsv(filter: AuditFilter): Promise<void> {
  const url = `/api/v1/admin/audit/export?${params({ ...filter })}`;
  const get = () =>
    fetch(url, {
      headers: { Authorization: `Bearer ${getAccessToken() ?? ''}`, Accept: 'text/csv' },
      credentials: 'same-origin',
    });
  let res = await get();
  if (res.status === 401 && (await refreshSession())) res = await get();
  if (!res.ok) throw new ApiError(res.status, 'EXPORT_FAILED', 'The export could not be created. Try again.');
  const blob = await res.blob();
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'activity-log.csv';
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** "400 days" → "1 year, 35 days" style hint. */
export function describeDays(days: number): string {
  const years = Math.floor(days / 365);
  const rest = days % 365;
  if (!years) return `${days} ${days === 1 ? 'day' : 'days'}`;
  const y = `${years} ${years === 1 ? 'year' : 'years'}`;
  return rest ? `${y}, ${rest} ${rest === 1 ? 'day' : 'days'}` : y;
}
