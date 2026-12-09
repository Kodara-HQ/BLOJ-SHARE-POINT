/**
 * Batch form of the policy engine for lists: builds each item's ItemContext from its (cached)
 * folder context plus the item's own ACL and share rows, so a page of N items costs a handful of
 * queries instead of N chains. Produces exactly what loadDocumentContext / loadFolderContext would
 * (checked by test/integration/library.test.ts).
 */
import type { Knex } from 'knex';
import { forbidden, notFound } from '../../lib/errors.js';
import {
  effectivePermissions,
  loadFolderContext,
  reviewStepsFor,
  SHARE_COLUMNS,
  toAclEntry,
  toShareEntry,
  type AclEntry,
  type DocumentAction,
  type ItemContext,
  type LibraryType,
  type ShareEntry,
} from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';

export interface FolderPermissionRow {
  id: number;
  parent_id: number | null;
  owner_id: number;
  library_type: LibraryType;
  department_id: number | null;
  inherit_permissions: number;
  is_confidential: number;
  deleted_at: Date | null;
}

export interface DocumentPermissionRow {
  id: number;
  folder_id: number;
  owner_id: number;
  department_id: number | null;
  is_locked: number;
  deleted_at: Date | null;
}

type Kind = 'document' | 'folder';

export class PermissionResolver {
  private readonly folders = new Map<number, Promise<ItemContext | null>>();

  constructor(
    private readonly db: Knex,
    readonly principal: Principal,
    private readonly now = new Date(),
  ) {}

  folderContext(folderId: number): Promise<ItemContext | null> {
    let ctx = this.folders.get(folderId);
    if (!ctx) {
      ctx = loadFolderContext(this.db, folderId);
      this.folders.set(folderId, ctx);
    }
    return ctx;
  }

  private async ownRows(kind: Kind, ids: number[]) {
    const column = kind === 'document' ? 'document_id' : 'folder_id';
    const acl = new Map<number, AclEntry[]>();
    const shares = new Map<number, ShareEntry[]>();
    if (ids.length === 0) return { acl, shares };
    const [aclRows, shareRows] = await Promise.all([
      this.db('document_permissions').whereIn(column, ids).select<Record<string, unknown>[]>('*'),
      this.db('document_shares')
        .whereIn(column, ids)
        .select<Record<string, unknown>[]>(...SHARE_COLUMNS),
    ]);
    for (const r of aclRows) {
      const id = r[column] as number;
      acl.set(id, [...(acl.get(id) ?? []), toAclEntry(r, 0)]);
    }
    for (const r of shareRows) {
      const id = r[column] as number;
      shares.set(id, [...(shares.get(id) ?? []), toShareEntry(r)]);
    }
    return { acl, shares };
  }

  async folderContexts(rows: readonly FolderPermissionRow[]): Promise<Map<number, ItemContext>> {
    const own = await this.ownRows(
      'folder',
      rows.map((r) => r.id),
    );
    const result = new Map<number, ItemContext>();
    for (const r of rows) {
      const parent = r.parent_id === null ? null : await this.folderContext(r.parent_id);
      const ownAcl = own.acl.get(r.id) ?? [];
      result.set(r.id, {
        kind: 'folder',
        id: r.id,
        ownerId: r.owner_id,
        library: r.library_type,
        departmentId: r.department_id,
        confidential: Boolean(r.is_confidential) || Boolean(parent?.confidential),
        deleted: r.deleted_at !== null || Boolean(parent?.deleted),
        locked: false,
        acl:
          parent && r.inherit_permissions
            ? [...ownAcl, ...parent.acl.map((e) => ({ ...e, distance: e.distance + 1 }))]
            : ownAcl,
        shares: [...(own.shares.get(r.id) ?? []), ...(parent?.shares ?? [])],
      });
    }
    return result;
  }

  async documentContexts(rows: readonly DocumentPermissionRow[]): Promise<Map<number, ItemContext>> {
    const ids = rows.map((r) => r.id);
    const [own, reviewSteps] = await Promise.all([
      this.ownRows('document', ids),
      reviewStepsFor(this.db, ids),
    ]);
    const result = new Map<number, ItemContext>();
    for (const r of rows) {
      const folder = await this.folderContext(r.folder_id);
      if (!folder) continue;
      result.set(r.id, {
        kind: 'document',
        id: r.id,
        ownerId: r.owner_id,
        library: folder.library,
        departmentId: r.department_id,
        confidential: folder.confidential,
        deleted: r.deleted_at !== null || folder.deleted,
        locked: Boolean(r.is_locked),
        acl: [...(own.acl.get(r.id) ?? []), ...folder.acl.map((e) => ({ ...e, distance: e.distance + 1 }))],
        shares: [...(own.shares.get(r.id) ?? []), ...folder.shares],
        reviewSteps: reviewSteps.get(r.id) ?? [],
      });
    }
    return result;
  }

  async forFolders(rows: readonly FolderPermissionRow[]): Promise<Map<number, Set<DocumentAction>>> {
    const contexts = await this.folderContexts(rows);
    return new Map(
      [...contexts].map(([id, ctx]) => [id, effectivePermissions(this.principal, ctx, this.now)]),
    );
  }

  async forDocuments(rows: readonly DocumentPermissionRow[]): Promise<Map<number, Set<DocumentAction>>> {
    const contexts = await this.documentContexts(rows);
    return new Map(
      [...contexts].map(([id, ctx]) => [id, effectivePermissions(this.principal, ctx, this.now)]),
    );
  }

  async folder(row: FolderPermissionRow): Promise<Set<DocumentAction>> {
    return (await this.forFolders([row])).get(row.id) ?? new Set();
  }

  async document(row: DocumentPermissionRow): Promise<Set<DocumentAction>> {
    return (await this.forDocuments([row])).get(row.id) ?? new Set();
  }
}

/**
 * Enforces an action: items the user can't see are reported as missing (no existence leak),
 * visible items without the action get 403 (docs/03 §4).
 */
export function assertAllowed(
  perms: ReadonlySet<DocumentAction>,
  action: DocumentAction,
  missingCode: string,
): void {
  if (!perms.has('document.view')) throw notFound(missingCode, 'Item not found');
  if (!perms.has(action)) throw forbidden();
}
