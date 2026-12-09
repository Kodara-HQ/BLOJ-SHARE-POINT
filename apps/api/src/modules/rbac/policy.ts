/**
 * The single policy engine (docs/03 §4). Every document/folder access decision goes through
 * `effectivePermissions`; list queries use the equivalent SQL predicate in visibility.ts.
 * The two are kept in agreement by test/integration/rbac-matrix.test.ts.
 */
import { DOCUMENT_PERMISSIONS, type DocumentPermission } from '@dmcs/shared';
import type { Knex } from 'knex';
import { hasRole, isDocumentPermission, type Principal } from './principal.js';

/** Document actions plus restoring an item out of the Recycle Bin. */
export type DocumentAction = DocumentPermission | 'document.restore';

export type LibraryType = 'personal' | 'department' | 'company';

/** Who an approval step is assigned to (approval_steps / workflow step columns). */
export interface StepAssignment {
  approver_type: 'user' | 'role' | 'group' | 'department_head';
  approver_role_id: number | null;
  approver_user_id: number | null;
  approver_group_id: number | null;
  approver_department_id: number | null;
}

/** Roles that approve role-assigned steps for every department. */
export const APPROVAL_COMPANY_ROLES: ReadonlySet<string> = new Set(['super_admin', 'company_admin']);

/** Approvals whose reviewers may read the document (docs/03 §4 rule 6b). */
export const OPEN_APPROVAL_STATUSES = ['in_progress', 'changes_requested'] as const;

/** Whether `p` is one of the people a step is assigned to (ignores the submitter rule). */
export function isStepAssignee(p: Principal, step: StepAssignment): boolean {
  if (!p.active) return false;
  switch (step.approver_type) {
    case 'user':
    case 'department_head':
      return step.approver_user_id === p.userId;
    case 'group':
      return step.approver_group_id !== null && p.groupIds.has(step.approver_group_id);
    case 'role':
      return p.roles.some(
        (r) =>
          r.roleId === step.approver_role_id &&
          (step.approver_department_id === null ||
            APPROVAL_COMPANY_ROLES.has(r.code) ||
            (r.departmentId ?? p.primaryDepartmentId) === step.approver_department_id),
      );
  }
}

export interface AclEntry {
  /** 0 = the item itself, 1 = its folder (or parent folder), … */
  distance: number;
  principalUserId: number | null;
  principalDepartmentId: number | null;
  principalGroupId: number | null;
  principalRoleId: number | null;
  flags: Partial<Record<DocumentPermission, boolean>>;
}

export interface ShareEntry {
  targetUserId: number | null;
  targetDepartmentId: number | null;
  targetGroupId: number | null;
  canView: boolean;
  canEdit: boolean;
  canDownload: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface ItemContext {
  kind: 'document' | 'folder';
  id: number;
  ownerId: number;
  library: LibraryType;
  departmentId: number | null;
  confidential: boolean;
  deleted: boolean;
  locked: boolean;
  /** ACL rows on the item and its ancestors, already cut at the first inheritance break. */
  acl: readonly AclEntry[];
  /** Shares on the item and all of its ancestors. */
  shares: readonly ShareEntry[];
  /** Documents only: the steps of open approvals on it, whose assignees may read it. */
  reviewSteps?: readonly StepAssignment[];
}

/**
 * What an owner may do with their own items (docs/03 "Owner rule"). Upload is included so owners
 * can add files and subfolders to their own folders, which is what makes "My files" usable.
 */
export const OWNER_PERMISSIONS: readonly DocumentPermission[] = [
  'document.view',
  'document.upload',
  'document.edit',
  'document.download',
  'document.rename',
  'document.move',
  'document.delete',
  'document.share',
  'document.restore_version',
];

/** Permissions a department-scope grant also gives on the company library. */
export const COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS: readonly DocumentPermission[] = [
  'document.view',
  'document.download',
  'document.upload',
  'document.edit',
];

/** Removed from everyone except Super/Company Admins while an item is locked. */
export const LOCK_REMOVES: readonly DocumentPermission[] = [
  'document.edit',
  'document.rename',
  'document.move',
  'document.delete',
];

export const ACL_FLAG_COLUMNS: Record<DocumentPermission, string> = {
  'document.view': 'can_view',
  'document.upload': 'can_upload',
  'document.edit': 'can_edit',
  'document.download': 'can_download',
  'document.delete': 'can_delete',
  'document.rename': 'can_rename',
  'document.move': 'can_move',
  'document.share': 'can_share',
  'document.approve': 'can_approve',
  'document.manage_permissions': 'can_manage_permissions',
  'document.restore_version': 'can_restore_versions',
};

/** The owner rule applies to anyone holding at least one role other than Viewer. */
export const ownerRuleApplies = (p: Principal) => p.roles.some((r) => r.code !== 'viewer');
export const isLockExempt = (p: Principal) => hasRole(p, 'super_admin') || hasRole(p, 'company_admin');

function matchesAcl(p: Principal, e: AclEntry): boolean {
  return (
    (e.principalUserId !== null && e.principalUserId === p.userId) ||
    (e.principalDepartmentId !== null && p.departmentIds.has(e.principalDepartmentId)) ||
    (e.principalGroupId !== null && p.groupIds.has(e.principalGroupId)) ||
    (e.principalRoleId !== null && p.roleIds.has(e.principalRoleId))
  );
}

function matchesShare(p: Principal, s: ShareEntry, now: Date): boolean {
  if (s.revokedAt !== null || (s.expiresAt !== null && s.expiresAt <= now)) return false;
  return (
    (s.targetUserId !== null && s.targetUserId === p.userId) ||
    (s.targetDepartmentId !== null && p.departmentIds.has(s.targetDepartmentId)) ||
    (s.targetGroupId !== null && p.groupIds.has(s.targetGroupId))
  );
}

/** Steps 2–8 of the algorithm, ignoring the Recycle Bin. */
function livePermissions(p: Principal, item: ItemContext, now: Date): Set<DocumentPermission> {
  const result = new Set<DocumentPermission>();
  const isOwner = item.ownerId === p.userId;

  // 3. Role grants by scope.
  for (const g of p.grants) {
    if (!isDocumentPermission(g.permission)) continue;
    const perm = g.permission;
    switch (g.scope) {
      case 'company':
        if (
          item.library !== 'personal' &&
          (!item.confidential ||
            g.role === 'super_admin' ||
            (item.departmentId !== null && p.departmentIds.has(item.departmentId)))
        ) {
          result.add(perm);
        }
        break;
      case 'department':
        if (
          item.library === 'department' &&
          item.departmentId !== null &&
          item.departmentId === g.departmentId
        ) {
          result.add(perm);
        } else if (
          item.library === 'company' &&
          !item.confidential &&
          COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS.includes(perm)
        ) {
          result.add(perm);
        }
        break;
      case 'own':
        if (isOwner) result.add(perm);
        break;
    }
  }

  // 4. Owner rule.
  if (isOwner && ownerRuleApplies(p)) for (const perm of OWNER_PERMISSIONS) result.add(perm);

  // 5. Explicit ACL entries (already limited by inheritance breaks).
  for (const e of item.acl) {
    if (!matchesAcl(p, e)) continue;
    for (const perm of DOCUMENT_PERMISSIONS) if (e.flags[perm]) result.add(perm);
  }

  // 6. Active shares.
  for (const s of item.shares) {
    if (!matchesShare(p, s, now)) continue;
    if (s.canView) result.add('document.view');
    if (s.canEdit) result.add('document.edit');
    if (s.canDownload) result.add('document.download');
  }

  // 6b. Approvers: people a step of an open approval is assigned to can read the document,
  // even outside their department, so they can review it.
  if (item.reviewSteps?.some((s) => isStepAssignee(p, s))) {
    result.add('document.view');
    result.add('document.download');
  }

  // 7. Locks.
  if (item.locked && !isLockExempt(p)) for (const perm of LOCK_REMOVES) result.delete(perm);

  // 8. Nothing is possible without visibility.
  if (result.size > 0) result.add('document.view');
  return result;
}

export function effectivePermissions(p: Principal, item: ItemContext, now = new Date()): Set<DocumentAction> {
  // 0. Inactive users get nothing.
  if (!p.active) return new Set();
  // 1. Recycle Bin: only the owner or someone who could delete it may see and restore it.
  if (item.deleted) {
    const live = livePermissions(p, { ...item, deleted: false, locked: false }, now);
    return item.ownerId === p.userId || live.has('document.delete')
      ? new Set<DocumentAction>(['document.view', 'document.restore'])
      : new Set();
  }
  return livePermissions(p, item, now);
}

// ---------------------------------------------------------------------------
// Loading an item's context from the database
// ---------------------------------------------------------------------------

interface FolderRow {
  id: number;
  path: string;
  library_type: LibraryType;
  department_id: number | null;
  owner_id: number;
  inherit_permissions: number;
  is_confidential: number;
  deleted_at: Date | null;
}

const FOLDER_COLUMNS = [
  'id',
  'path',
  'library_type',
  'department_id',
  'owner_id',
  'inherit_permissions',
  'is_confidential',
  'deleted_at',
] as const;

/** Folder ids in a materialised path ('/1/7/42/'), root first. */
export function pathIds(path: string): number[] {
  return path
    .split('/')
    .filter(Boolean)
    .map((s) => Number(s));
}

async function aclFor(db: Knex, documentId: number | null, chain: FolderRow[]): Promise<AclEntry[]> {
  // chain: nearest folder first. Stop after the first folder that breaks inheritance.
  const included: FolderRow[] = [];
  for (const f of chain) {
    included.push(f);
    if (!f.inherit_permissions) break;
  }
  if (documentId === null && included.length === 0) return [];
  const distanceByFolder = new Map(included.map((f, i) => [f.id, i + (documentId === null ? 0 : 1)]));
  const rows = await db('document_permissions')
    .where((q) => {
      if (documentId !== null) q.orWhere('document_id', documentId);
      if (included.length) q.orWhereIn('folder_id', [...distanceByFolder.keys()]);
    })
    .select<Record<string, number | null>[]>('*');
  return rows.map((r) =>
    toAclEntry(r, r.document_id !== null ? 0 : (distanceByFolder.get(r.folder_id as number) ?? 0)),
  );
}

/** Maps a document_permissions row. */
export function toAclEntry(r: Record<string, unknown>, distance: number): AclEntry {
  return {
    distance,
    principalUserId: r.principal_user_id as number | null,
    principalDepartmentId: r.principal_department_id as number | null,
    principalGroupId: r.principal_group_id as number | null,
    principalRoleId: r.principal_role_id as number | null,
    flags: Object.fromEntries(
      DOCUMENT_PERMISSIONS.map((perm) => [perm, Boolean(r[ACL_FLAG_COLUMNS[perm]])]),
    ) as AclEntry['flags'],
  };
}

export const SHARE_COLUMNS = [
  'document_id',
  'folder_id',
  'target_user_id',
  'target_department_id',
  'target_group_id',
  'can_view',
  'can_edit',
  'can_download',
  'expires_at',
  'revoked_at',
] as const;

/** Maps a document_shares row (selected with SHARE_COLUMNS). */
export function toShareEntry(r: Record<string, unknown>): ShareEntry {
  return {
    targetUserId: r.target_user_id as number | null,
    targetDepartmentId: r.target_department_id as number | null,
    targetGroupId: r.target_group_id as number | null,
    canView: Boolean(r.can_view),
    canEdit: Boolean(r.can_edit),
    canDownload: Boolean(r.can_download),
    expiresAt: r.expires_at as Date | null,
    revokedAt: r.revoked_at as Date | null,
  };
}

async function sharesFor(db: Knex, documentId: number | null, folderIds: number[]): Promise<ShareEntry[]> {
  if (documentId === null && folderIds.length === 0) return [];
  const rows = await db('document_shares')
    .where((q) => {
      if (documentId !== null) q.orWhere('document_id', documentId);
      if (folderIds.length) q.orWhereIn('folder_id', folderIds);
    })
    .select<Record<string, unknown>[]>(...SHARE_COLUMNS);
  return rows.map(toShareEntry);
}

async function folderChain(db: Knex, folder: FolderRow): Promise<FolderRow[]> {
  const ids = pathIds(folder.path);
  const rows = await db<FolderRow>('folders')
    .whereIn('id', ids)
    .select(...FOLDER_COLUMNS);
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Nearest first.
  return ids
    .reverse()
    .map((id) => byId.get(id))
    .filter((r): r is FolderRow => Boolean(r));
}

export async function loadFolderContext(db: Knex, folderId: number): Promise<ItemContext | null> {
  const folder = await db<FolderRow>('folders')
    .where({ id: folderId })
    .first(...FOLDER_COLUMNS);
  if (!folder) return null;
  const chain = await folderChain(db, folder);
  const [acl, shares] = await Promise.all([
    aclFor(db, null, chain),
    sharesFor(
      db,
      null,
      chain.map((f) => f.id),
    ),
  ]);
  return {
    kind: 'folder',
    id: folder.id,
    ownerId: folder.owner_id,
    library: folder.library_type,
    departmentId: folder.department_id,
    confidential: chain.some((f) => Boolean(f.is_confidential)),
    deleted: chain.some((f) => f.deleted_at !== null),
    locked: false,
    acl,
    shares,
  };
}

/**
 * Approval steps that give read access to each document, keyed by document id: every step of
 * an open approval, plus (as a 'user' step) each step someone has already decided, so
 * reviewers can look back at what they approved.
 */
export async function reviewStepsFor(
  db: Knex,
  documentIds: readonly number[],
): Promise<Map<number, StepAssignment[]>> {
  const result = new Map<number, StepAssignment[]>();
  if (!documentIds.length) return result;
  const rows = await db('approval_steps as s')
    .join('approvals as a', 'a.id', 's.approval_id')
    .whereIn('a.document_id', documentIds)
    .where((w) => w.whereIn('a.status', OPEN_APPROVAL_STATUSES).orWhereNotNull('s.decided_by'))
    .select<(StepAssignment & { document_id: number; status: string; decided_by: number | null })[]>(
      'a.document_id',
      'a.status',
      's.decided_by',
      's.approver_type',
      's.approver_role_id',
      's.approver_user_id',
      's.approver_group_id',
      's.approver_department_id',
    );
  const open = new Set<string>(OPEN_APPROVAL_STATUSES);
  for (const r of rows) {
    const { document_id, status, decided_by, ...step } = r;
    const list = result.get(document_id) ?? [];
    if (open.has(status)) list.push(step);
    if (decided_by !== null) {
      list.push({
        approver_type: 'user',
        approver_user_id: decided_by,
        approver_role_id: null,
        approver_group_id: null,
        approver_department_id: null,
      });
    }
    result.set(document_id, list);
  }
  return result;
}

export async function loadDocumentContext(db: Knex, documentId: number): Promise<ItemContext | null> {
  const doc = await db('documents').where({ id: documentId }).first<
    | {
        id: number;
        folder_id: number;
        owner_id: number;
        department_id: number | null;
        is_locked: number;
        deleted_at: Date | null;
      }
    | undefined
  >('id', 'folder_id', 'owner_id', 'department_id', 'is_locked', 'deleted_at');
  if (!doc) return null;
  const folder = await db<FolderRow>('folders')
    .where({ id: doc.folder_id })
    .first(...FOLDER_COLUMNS);
  if (!folder) return null;
  const chain = await folderChain(db, folder);
  const [acl, shares, reviewSteps] = await Promise.all([
    aclFor(db, doc.id, chain),
    sharesFor(
      db,
      doc.id,
      chain.map((f) => f.id),
    ),
    reviewStepsFor(db, [doc.id]),
  ]);
  return {
    kind: 'document',
    id: doc.id,
    ownerId: doc.owner_id,
    library: folder.library_type,
    departmentId: doc.department_id,
    confidential: chain.some((f) => Boolean(f.is_confidential)),
    deleted: doc.deleted_at !== null || chain.some((f) => f.deleted_at !== null),
    locked: Boolean(doc.is_locked),
    acl,
    shares,
    reviewSteps: reviewSteps.get(doc.id) ?? [],
  };
}
