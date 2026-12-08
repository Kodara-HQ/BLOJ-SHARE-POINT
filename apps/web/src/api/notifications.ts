import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut } from './client';

export const CATEGORIES = ['approvals', 'sharing', 'permissions', 'documents'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  approvals: 'Approvals',
  sharing: 'Sharing',
  permissions: 'Access changes',
  documents: 'Document activity',
};
export const CATEGORY_HINT: Record<Category, string> = {
  approvals: 'Requests for your review, decisions on what you submitted, overdue reminders.',
  sharing: 'Documents and folders shared with you.',
  permissions: 'Access given to you, changed or removed, and changes to who can open your files.',
  documents: 'Uploads, new versions and deletions in folders and documents you own or favourited.',
};

export interface AppNotification {
  id: number;
  type: string;
  category: Category;
  title: string;
  body: string | null;
  entityType: 'document' | 'folder' | 'approval' | null;
  entityUuid: string | null;
  link: string | null;
  actor: { uuid: string; displayName: string } | null;
  read: boolean;
  createdAt: string;
}

interface Page {
  items: AppNotification[];
  nextCursor: number | null;
}

export interface ActivityEntry {
  id: number;
  action: string;
  actor: { uuid: string; displayName: string } | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export const notificationKeys = {
  all: ['notifications'] as const,
  list: (filter: { category?: Category; unread?: boolean }) => ['notifications', 'list', filter] as const,
  latest: ['notifications', 'latest'] as const,
  count: ['notifications', 'count'] as const,
  prefs: ['notifications', 'prefs'] as const,
};
export const activityKey = (kind: 'document' | 'folder', uuid: string) => ['activity', kind, uuid] as const;

export const useUnreadCount = () =>
  useQuery({
    queryKey: notificationKeys.count,
    queryFn: () => apiGet<{ unread: number }>('/notifications/count'),
    select: (r) => r.unread,
    // Live updates arrive over the socket; this is the fallback when it is down.
    refetchInterval: 120_000,
  });

export const useLatestNotifications = (enabled: boolean) =>
  useQuery({
    queryKey: notificationKeys.latest,
    queryFn: () => apiGet<Page>('/notifications?limit=10'),
    enabled,
  });

export function useNotifications(filter: { category?: Category; unread?: boolean }) {
  return useInfiniteQuery({
    queryKey: notificationKeys.list(filter),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '30' });
      if (filter.category) q.set('category', filter.category);
      if (filter.unread) q.set('unread', 'true');
      if (pageParam) q.set('before', String(pageParam));
      return apiGet<Page>(`/notifications?${q.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useMarkRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (target: { ids: number[] } | { all: true }) =>
      apiPost<{ updated: number; unread: number }>('/notifications/read', target),
    onSuccess: (r) => queryClient.setQueryData(notificationKeys.count, { unread: r.unread }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

export const useNotificationPrefs = () =>
  useQuery({
    queryKey: notificationKeys.prefs,
    queryFn: () => apiGet<{ email: Record<Category, boolean> }>('/me/notification-preferences'),
  });

export function useSaveNotificationPrefs() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (email: Partial<Record<Category, boolean>>) =>
      apiPut<{ email: Record<Category, boolean> }>('/me/notification-preferences', { email }),
    onSuccess: (r) => queryClient.setQueryData(notificationKeys.prefs, r),
  });
}

export const useActivity = (kind: 'document' | 'folder', uuid: string) =>
  useQuery({
    queryKey: activityKey(kind, uuid),
    queryFn: () => apiGet<ActivityEntry[]>(`/activity?entityType=${kind}&entityUuid=${uuid}`),
  });

/** "Today", "This week" or "Earlier" (docs/06: notifications page grouping). */
export function dayGroup(iso: string, now = new Date()): 'Today' | 'This week' | 'Earlier' {
  const d = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d >= startOfToday) return 'Today';
  if (d.getTime() >= startOfToday.getTime() - 6 * 86_400_000) return 'This week';
  return 'Earlier';
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
/** "5 minutes ago", "yesterday"… */
export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(Math.round(s), 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day');
  return new Date(iso).toLocaleDateString();
}

/** One line of plain English for an audit action, e.g. "uploaded a new version (v3)". */
export function describeActivity(
  e: Pick<ActivityEntry, 'action'> & { details?: ActivityEntry['details'] },
): string {
  const d = e.details ?? {};
  const v = typeof d.versionNumber === 'number' ? ` (v${d.versionNumber})` : '';
  const who = (x: unknown) =>
    x && typeof x === 'object' && 'name' in x ? String((x as { name: unknown }).name) : 'someone';
  switch (e.action) {
    case 'document.uploaded':
      return 'uploaded the document';
    case 'document.created':
      return 'created the document';
    case 'document.version_uploaded':
      return `uploaded a new version${v}`;
    case 'document.edited_online':
      return `saved changes in the editor${v}`;
    case 'document.version_restored':
      return `restored an earlier version${v}`;
    case 'document.renamed':
      return 'renamed it';
    case 'document.updated':
      return 'updated its details';
    case 'document.moved':
      return 'moved it';
    case 'document.copied':
      return 'made a copy';
    case 'document.retention_flag_for_review':
      return 'was flagged for review by a retention policy';
    case 'document.retention_archive':
      return 'was archived by a retention policy';
    case 'document.retention_move_to_recycle_bin':
      return 'was moved to the Recycle Bin by a retention policy';
    case 'document.purged':
      return 'deleted it permanently';
    case 'document.deleted':
      return 'moved it to the Recycle Bin';
    case 'document.restored':
      return 'restored it from the Recycle Bin';
    case 'document.downloaded':
      return `downloaded it${v}`;
    case 'document.editor_opened':
      return 'opened it in the editor';
    case 'share.created':
      return `shared it with ${who(d.recipient)}`;
    case 'share.changed':
      return 'changed a share';
    case 'share.revoked':
      return 'stopped a share';
    case 'permission.granted':
      return `gave ${who(d.principal)} access`;
    case 'permission.changed':
      return 'changed someone’s access';
    case 'permission.revoked':
      return 'removed someone’s access';
    case 'external_link.created':
      return 'created an external link';
    case 'external_link.revoked':
      return 'revoked an external link';
    case 'external_link.viewed':
    case 'external_link.downloaded':
      return 'was opened through an external link';
    default:
      return e.action.replace(/^[a-z]+./, '').replace(/_/g, ' ');
  }
}
