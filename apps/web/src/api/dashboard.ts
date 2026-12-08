import { useQuery } from '@tanstack/react-query';
import { apiGet } from './client';
import type { DocumentItem, FolderItem } from './library';

export interface PersonRef {
  uuid: string;
  displayName: string;
}

export interface Dashboard {
  totals: { documents: number; folders: number; storageBytes: number; pendingApprovals: number };
  quota: { department: string; usedBytes: number; quotaBytes: number } | null;
  recentUploads: DocumentItem[];
  recentlyModified: DocumentItem[];
  sharedWithMe: { folders: FolderItem[]; documents: DocumentItem[] };
  myDepartment: {
    id: number;
    code: string;
    name: string;
    memberCount: number;
    members: (PersonRef & { jobTitle: string | null })[];
    latestDocuments: DocumentItem[];
  } | null;
  recentActivity: {
    id: number;
    action: string;
    actor: PersonRef | null;
    document: { uuid: string; name: string };
    createdAt: string;
  }[];
  activeCollaborators: { document: { uuid: string; name: string }; users: PersonRef[] }[];
}

export const dashboardKey = ['dashboard'] as const;

export const useDashboard = () =>
  useQuery({
    queryKey: dashboardKey,
    queryFn: () => apiGet<Dashboard>('/dashboard'),
    // Presence and activity change while the page is open.
    refetchInterval: 60_000,
  });

/** Share of a quota in use, 0–100. */
export const quotaPercent = (used: number, quota: number) =>
  quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
