import { fileTypeFor } from '@dmcs/shared';
import { useQuery } from '@tanstack/react-query';
import { apiGet, apiPost } from './client';
import { can, type DocumentItem, type LibraryItem } from './library';

export type ReadOnlyReason = 'no_permission' | 'locked' | 'format' | null;

export interface EditorConfig {
  documentServerUrl: string;
  mode: 'edit' | 'view';
  readOnlyReason: ReadOnlyReason;
  config: Record<string, unknown>;
  token: string;
}

export interface Collaborator {
  uuid: string;
  displayName: string;
  connectedAt: string;
  lastSeenAt: string;
}

export const BLANK_TYPES = [
  { type: 'docx', label: 'Document' },
  { type: 'xlsx', label: 'Spreadsheet' },
  { type: 'pptx', label: 'Presentation' },
] as const;
export type BlankType = (typeof BLANK_TYPES)[number]['type'];

export const editorKeys = {
  settings: ['editor', 'settings'] as const,
  collaborators: (uuid: string) => ['editor', 'collaborators', uuid] as const,
};

/** Whether online editing is configured on this server. */
export const useEditorEnabled = () =>
  useQuery({
    queryKey: editorKeys.settings,
    queryFn: () => apiGet<{ enabled: boolean }>('/editor/settings'),
    staleTime: 10 * 60_000,
    select: (s) => s.enabled,
  }).data ?? false;

/** Office documents open in the ONLYOFFICE editor (view-only formats open read-only). */
export const opensInEditor = (item: LibraryItem): item is DocumentItem =>
  item.kind === 'document' && Boolean(fileTypeFor(item.extension)?.editorType) && item.fileKind !== 'pdf';

export const canEditOnline = (item: DocumentItem) =>
  Boolean(fileTypeFor(item.extension)?.editable) && can(item, 'document.edit') && !item.isLocked;

export const useCollaborators = (uuid: string, enabled = true) =>
  useQuery({
    queryKey: editorKeys.collaborators(uuid),
    queryFn: () => apiGet<Collaborator[]>(`/documents/${uuid}/collaborators`),
    enabled,
    refetchInterval: 10_000,
  });

export const editorApi = {
  config: (uuid: string, mode: 'edit' | 'view') =>
    apiGet<EditorConfig>(`/documents/${uuid}/editor-config?mode=${mode}`),
  forceSave: (uuid: string) => apiPost<{ saved: boolean }>(`/documents/${uuid}/force-save`),
  createBlank: (folderUuid: string, name: string, type: BlankType) =>
    apiPost<DocumentItem>('/documents/new', { folderUuid, name, type }),
};

export const READ_ONLY_MESSAGES: Record<Exclude<ReadOnlyReason, null>, string> = {
  no_permission: 'You can view this document but not edit it.',
  locked: 'This document is locked, so it opens read-only.',
  format:
    'This format opens read-only in the browser. Only .docx, .xlsx, .pptx and OpenDocument files can be edited here.',
};
