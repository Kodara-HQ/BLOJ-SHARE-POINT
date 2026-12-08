import { fileKindFor, type FileKind } from '@dmcs/shared';
import type { Knex } from 'knex';
import type { DocumentAction, LibraryType } from '../rbac/policy.js';
import type { DocumentPermissionRow, FolderPermissionRow, PermissionResolver } from './permissions.js';

export interface FolderRow extends FolderPermissionRow {
  uuid: string;
  name: string;
  path: string;
  depth: number;
  description: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_by: number | null;
}

export interface DocumentRow extends DocumentPermissionRow {
  uuid: string;
  storage_area: string;
  name: string;
  extension: string;
  mime_type: string;
  size_bytes: number;
  current_version_id: number | null;
  version_count: number;
  description: string | null;
  category_id: number | null;
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | 'archived';
  lock_reason: string | null;
  last_modified_by: number | null;
  last_modified_at: Date | null;
  created_at: Date;
  updated_at: Date;
  deleted_by: number | null;
  purge_after: Date | null;
}

export const FOLDER_COLUMNS = [
  'f.id',
  'f.uuid',
  'f.name',
  'f.parent_id',
  'f.library_type',
  'f.department_id',
  'f.owner_id',
  'f.path',
  'f.depth',
  'f.description',
  'f.inherit_permissions',
  'f.is_confidential',
  'f.created_at',
  'f.updated_at',
  'f.deleted_at',
  'f.deleted_by',
] as const;

export const DOCUMENT_COLUMNS = [
  'd.id',
  'd.uuid',
  'd.folder_id',
  'd.department_id',
  'd.storage_area',
  'd.owner_id',
  'd.name',
  'd.extension',
  'd.mime_type',
  'd.size_bytes',
  'd.current_version_id',
  'd.version_count',
  'd.description',
  'd.category_id',
  'd.status',
  'd.is_locked',
  'd.lock_reason',
  'd.last_modified_by',
  'd.last_modified_at',
  'd.created_at',
  'd.updated_at',
  'd.deleted_at',
  'd.deleted_by',
  'd.purge_after',
] as const;

export async function findFolder(db: Knex, where: { uuid: string } | { id: number }) {
  const key = 'uuid' in where ? { 'f.uuid': where.uuid } : { 'f.id': where.id };
  return db('folders as f')
    .where(key)
    .first<FolderRow | undefined>(...FOLDER_COLUMNS);
}

export async function findDocument(db: Knex, where: { uuid: string } | { id: number }) {
  const key = 'uuid' in where ? { 'd.uuid': where.uuid } : { 'd.id': where.id };
  return db('documents as d')
    .where(key)
    .first<DocumentRow | undefined>(...DOCUMENT_COLUMNS);
}

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export interface UserRef {
  uuid: string;
  displayName: string;
}
export interface DepartmentRef {
  id: number;
  code: string;
  name: string;
}

export interface FolderDto {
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
  effectivePermissions: DocumentAction[];
}

export interface DocumentDto {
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
  status: DocumentRow['status'];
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
  effectivePermissions: DocumentAction[];
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** Turns rows into response objects with a fixed number of lookup queries. */
export class Presenter {
  constructor(
    private readonly db: Knex,
    private readonly resolver: PermissionResolver,
  ) {}

  private async users(ids: Iterable<number | null>): Promise<Map<number, UserRef>> {
    const list = [...new Set([...ids].filter((v): v is number => v !== null))];
    if (!list.length) return new Map();
    const rows = await this.db('users')
      .whereIn('id', list)
      .select<{ id: number; uuid: string; first_name: string; last_name: string }[]>(
        'id',
        'uuid',
        'first_name',
        'last_name',
      );
    return new Map(rows.map((r) => [r.id, { uuid: r.uuid, displayName: `${r.first_name} ${r.last_name}` }]));
  }

  private async departments(ids: Iterable<number | null>): Promise<Map<number, DepartmentRef>> {
    const list = [...new Set([...ids].filter((v): v is number => v !== null))];
    if (!list.length) return new Map();
    const rows = await this.db('departments')
      .whereIn('id', list)
      .select<DepartmentRef[]>('id', 'code', 'name');
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async favourites(kind: 'document' | 'folder', ids: number[]): Promise<Set<number>> {
    if (!ids.length) return new Set();
    const column = kind === 'document' ? 'document_id' : 'folder_id';
    const rows = await this.db('favourites')
      .where({ user_id: this.resolver.principal.userId })
      .whereIn(column, ids)
      .pluck(column);
    return new Set(rows as number[]);
  }

  /** Folders the user can view, in input order. Pass `perms` if already computed. */
  async folders(rows: readonly FolderRow[], perms?: Map<number, Set<DocumentAction>>): Promise<FolderDto[]> {
    if (!rows.length) return [];
    const permissions = perms ?? (await this.resolver.forFolders(rows));
    const [users, departments, favs] = await Promise.all([
      this.users(rows.map((r) => r.owner_id)),
      this.departments(rows.map((r) => r.department_id)),
      this.favourites(
        'folder',
        rows.map((r) => r.id),
      ),
    ]);
    return rows
      .filter((r) => permissions.get(r.id)?.has('document.view'))
      .map((r) => ({
        kind: 'folder' as const,
        uuid: r.uuid,
        name: r.name,
        library: r.library_type,
        department: r.department_id === null ? null : (departments.get(r.department_id) ?? null),
        owner: users.get(r.owner_id) ?? null,
        description: r.description,
        isRoot: r.parent_id === null,
        isConfidential: Boolean(r.is_confidential),
        inheritPermissions: Boolean(r.inherit_permissions),
        isFavourite: favs.has(r.id),
        createdAt: iso(r.created_at)!,
        updatedAt: iso(r.updated_at)!,
        deletedAt: iso(r.deleted_at),
        effectivePermissions: [...permissions.get(r.id)!].sort(),
      }));
  }

  async documents(
    rows: readonly DocumentRow[],
    perms?: Map<number, Set<DocumentAction>>,
  ): Promise<DocumentDto[]> {
    if (!rows.length) return [];
    const permissions = perms ?? (await this.resolver.forDocuments(rows));
    const ids = rows.map((r) => r.id);
    const [users, departments, favs, folders, categories, tagRows, versions] = await Promise.all([
      this.users(rows.flatMap((r) => [r.owner_id, r.last_modified_by])),
      this.departments(rows.map((r) => r.department_id)),
      this.favourites('document', ids),
      this.db('folders')
        .whereIn('id', [...new Set(rows.map((r) => r.folder_id))])
        .select<{ id: number; uuid: string; library_type: LibraryType }[]>('id', 'uuid', 'library_type'),
      this.db('categories')
        .whereIn('id', [...new Set(rows.map((r) => r.category_id).filter((v) => v !== null))] as number[])
        .select<{ id: number; name: string }[]>('id', 'name'),
      this.db('document_tags as dt')
        .join('tags as t', 't.id', 'dt.tag_id')
        .whereIn('dt.document_id', ids)
        .orderBy('t.name')
        .select<{ document_id: number; name: string }[]>('dt.document_id', 't.name'),
      this.db('document_versions')
        .whereIn('id', rows.map((r) => r.current_version_id).filter((v) => v !== null) as number[])
        .select<{ id: number; version_number: number }[]>('id', 'version_number'),
    ]);
    const folderById = new Map(folders.map((f) => [f.id, f]));
    const categoryById = new Map(categories.map((c) => [c.id, c]));
    const versionById = new Map(versions.map((v) => [v.id, v.version_number]));
    const tags = new Map<number, string[]>();
    for (const t of tagRows) tags.set(t.document_id, [...(tags.get(t.document_id) ?? []), t.name]);

    return rows
      .filter((r) => permissions.get(r.id)?.has('document.view'))
      .map((r) => ({
        kind: 'document' as const,
        uuid: r.uuid,
        name: r.name,
        extension: r.extension,
        fileKind: fileKindFor(r.extension),
        mimeType: r.mime_type,
        sizeBytes: Number(r.size_bytes),
        versionCount: r.version_count,
        currentVersion:
          r.current_version_id === null ? null : (versionById.get(r.current_version_id) ?? null),
        description: r.description,
        category: r.category_id === null ? null : (categoryById.get(r.category_id) ?? null),
        tags: tags.get(r.id) ?? [],
        status: r.status,
        isLocked: Boolean(r.is_locked),
        lockReason: r.lock_reason,
        owner: users.get(r.owner_id) ?? null,
        lastModifiedBy: r.last_modified_by === null ? null : (users.get(r.last_modified_by) ?? null),
        lastModifiedAt: iso(r.last_modified_at),
        createdAt: iso(r.created_at)!,
        folderUuid: folderById.get(r.folder_id)?.uuid ?? '',
        library: folderById.get(r.folder_id)?.library_type ?? 'company',
        department: r.department_id === null ? null : (departments.get(r.department_id) ?? null),
        isFavourite: favs.has(r.id),
        deletedAt: iso(r.deleted_at),
        purgeAfter: iso(r.purge_after),
        effectivePermissions: [...permissions.get(r.id)!].sort(),
      }));
  }
}

/** True when MySQL rejected a row because of a unique key. */
export function isDuplicateKey(err: unknown, key?: string): boolean {
  const e = err as { code?: string; sqlMessage?: string };
  return e?.code === 'ER_DUP_ENTRY' && (!key || Boolean(e.sqlMessage?.includes(key)));
}
