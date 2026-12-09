/**
 * Sharing & explicit permissions (docs/03 §4 steps 5–6, docs/04 §3.6).
 *
 * The policy engine already evaluates ACL rows and shares; this module manages them:
 * - ACL entries on folders/documents, with inheritance and "stop inheriting" (optionally copying
 *   the inherited entries first, like SharePoint).
 * - Shares to users, departments and groups with an optional expiry, edit and revoke.
 * Nobody can hand out more than they hold on the item themselves (Super/Company Admins excepted).
 */
import { DOCUMENT_PERMISSIONS, type DocumentPermission } from '@dmcs/shared';
import type { Knex } from 'knex';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { LibraryBase, type Actor } from '../library/library.base.js';
import {
  DOCUMENT_COLUMNS,
  findDocument,
  findFolder,
  FOLDER_COLUMNS,
  type DocumentDto,
  type DocumentRow,
  type FolderDto,
  type FolderRow,
  type UserRef,
} from '../library/library.repo.js';
import type { PermissionResolver } from '../library/permissions.js';
import type { PrincipalRef } from '../notifications/activity.notifier.js';
import { ACL_FLAG_COLUMNS, isLockExempt, pathIds, type DocumentAction } from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';
import { visibleDocumentsQuery, visibleFoldersQuery } from '../rbac/visibility.js';
import {
  describePrincipals,
  resolvePrincipal,
  type PrincipalDto,
  type PrincipalInput,
  type ResolvedPrincipal,
} from './principals.js';

export type ItemKind = 'document' | 'folder';

/** Longest a share may run (also the default ceiling in the UI). */
export const MAX_SHARE_DAYS = 365;
export const MAX_RECIPIENTS = 50;

interface Item {
  kind: ItemKind;
  id: number;
  uuid: string;
  name: string;
  departmentId: number | null;
  /** Folder ids nearest first: for a folder this starts with the folder itself. */
  chainIds: number[];
  isRoot: boolean;
  inherit: boolean;
  perms: Set<DocumentAction>;
  ownerId: number;
}

interface ChainFolder {
  id: number;
  uuid: string;
  name: string;
  inherit_permissions: number;
}

interface AclRow {
  id: number;
  folder_id: number | null;
  document_id: number | null;
  principal_user_id: number | null;
  principal_department_id: number | null;
  principal_group_id: number | null;
  principal_role_id: number | null;
  granted_by: number | null;
  created_at: Date;
  [flag: string]: unknown;
}

interface ShareRow {
  id: number;
  folder_id: number | null;
  document_id: number | null;
  shared_by: number | null;
  target_user_id: number | null;
  target_department_id: number | null;
  target_group_id: number | null;
  can_view: number;
  can_edit: number;
  can_download: number;
  message: string | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

const SHARE_ROW_COLUMNS = [
  'id',
  'folder_id',
  'document_id',
  'shared_by',
  'target_user_id',
  'target_department_id',
  'target_group_id',
  'can_view',
  'can_edit',
  'can_download',
  'message',
  'expires_at',
  'revoked_at',
  'created_at',
] as const;

export interface AclEntryDto {
  id: number;
  principal: PrincipalDto;
  permissions: DocumentPermission[];
  inherited: boolean;
  /** The folder an inherited entry comes from. */
  via: { uuid: string; name: string } | null;
  grantedBy: UserRef | null;
  createdAt: string;
}

export interface PermissionsDto {
  inheritPermissions: boolean;
  canChangeInheritance: boolean;
  entries: AclEntryDto[];
}

export interface ShareDto {
  id: number;
  recipient: PrincipalDto;
  canEdit: boolean;
  canDownload: boolean;
  message: string | null;
  expiresAt: string | null;
  status: 'active' | 'expired';
  inherited: boolean;
  via: { uuid: string; name: string } | null;
  sharedBy: UserRef | null;
  createdAt: string;
  /** Whether the caller may change or revoke this share here. */
  canModify: boolean;
}

export interface ShareInfo {
  sharedBy: UserRef | null;
  sharedAt: string;
  expiresAt: string | null;
  canEdit: boolean;
  canDownload: boolean;
}

export interface ShareInput {
  targetType: ItemKind;
  targetUuid: string;
  recipients: Exclude<PrincipalInput, { type: 'role' }>[];
  canEdit: boolean;
  canDownload: boolean;
  expiresAt?: Date | null;
  message?: string | null;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const flagsOf = (r: Record<string, unknown>): DocumentPermission[] =>
  DOCUMENT_PERMISSIONS.filter((p) => Boolean(r[ACL_FLAG_COLUMNS[p]]));
const principalKey = (r: AclRow) =>
  r.principal_user_id !== null
    ? `u${r.principal_user_id}`
    : r.principal_department_id !== null
      ? `d${r.principal_department_id}`
      : r.principal_group_id !== null
        ? `g${r.principal_group_id}`
        : `r${r.principal_role_id}`;

const PRINCIPAL_COLUMN = {
  user: 'principal_user_id',
  department: 'principal_department_id',
  group: 'principal_group_id',
  role: 'principal_role_id',
} as const;
/** Who an ACL row is for. */
function principalOf(row: AclRow): PrincipalRef | null {
  for (const type of ['user', 'department', 'group', 'role'] as const) {
    const id = row[PRINCIPAL_COLUMN[type]];
    if (id !== null) return { type, id: Number(id) };
  }
  return null;
}

const SHARE_TARGET_COLUMN = {
  user: 'target_user_id',
  department: 'target_department_id',
  group: 'target_group_id',
} as const;

function isActive(s: Pick<ShareRow, 'revoked_at' | 'expires_at'>, now = new Date()): boolean {
  return s.revoked_at === null && (s.expires_at === null || new Date(s.expires_at) > now);
}

/** Restricts a `document_shares as s` query to active shares aimed at the principal. */
export function sharesForPrincipal(q: Knex.QueryBuilder, p: Principal, now = new Date()): Knex.QueryBuilder {
  return q
    .whereNull('s.revoked_at')
    .where((w) => w.whereNull('s.expires_at').orWhere('s.expires_at', '>', now))
    .where((w) => {
      w.where('s.target_user_id', p.userId);
      if (p.departmentIds.size) w.orWhereIn('s.target_department_id', [...p.departmentIds]);
      if (p.groupIds.size) w.orWhereIn('s.target_group_id', [...p.groupIds]);
    });
}

export class SharingService extends LibraryBase {
  // -------------------------------------------------------------------------
  // Loading items
  // -------------------------------------------------------------------------

  async item(
    resolver: PermissionResolver,
    kind: ItemKind,
    uuid: string,
    action: DocumentAction,
  ): Promise<Item> {
    if (kind === 'folder') {
      const { row, perms } = await this.folderFor(resolver, uuid, action);
      return {
        kind,
        id: row.id,
        uuid: row.uuid,
        name: row.name,
        departmentId: row.department_id,
        chainIds: pathIds(row.path).reverse(),
        isRoot: row.parent_id === null,
        inherit: Boolean(row.inherit_permissions),
        perms,
        ownerId: row.owner_id,
      };
    }
    const { row, perms } = await this.documentFor(resolver, uuid, action);
    const folder = await findFolder(this.db, { id: row.folder_id });
    return {
      kind,
      id: row.id,
      uuid: row.uuid,
      name: row.name,
      departmentId: row.department_id,
      chainIds: folder ? pathIds(folder.path).reverse() : [],
      isRoot: false,
      inherit: true,
      perms,
      ownerId: row.owner_id,
    };
  }

  private async itemById(resolver: PermissionResolver, kind: ItemKind, id: number): Promise<Item> {
    const row = kind === 'folder' ? await findFolder(this.db, { id }) : await findDocument(this.db, { id });
    if (!row) throw notFound('SHARE_NOT_FOUND', 'Share not found');
    return this.item(resolver, kind, row.uuid, 'document.view');
  }

  private async chainFolders(ids: number[]): Promise<ChainFolder[]> {
    if (!ids.length) return [];
    const rows = await this.db('folders')
      .whereIn('id', ids)
      .select<ChainFolder[]>('id', 'uuid', 'name', 'inherit_permissions');
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r): r is ChainFolder => Boolean(r));
  }

  /** Refuses to hand out anything the actor doesn't hold on the item (admins excepted). */
  private assertCanGrant(p: Principal, item: Item, permissions: Iterable<DocumentPermission>): void {
    if (isLockExempt(p)) return;
    const missing = [...permissions].filter((perm) => !item.perms.has(perm));
    if (missing.length) {
      throw new AppError(
        403,
        'GRANT_EXCEEDS_OWN_ACCESS',
        'You can only give others access you have yourself',
        { missing },
      );
    }
  }

  private async audit(actor: Actor, action: string, item: Item, details?: Record<string, unknown>) {
    await this.ctx.audit.record({
      actorId: actor.principal.userId,
      action,
      entityType: item.kind,
      entityId: item.id,
      entityLabel: item.name,
      departmentId: item.departmentId,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { uuid: item.uuid, ...details },
    });
  }

  // -------------------------------------------------------------------------
  // Explicit permissions (ACL)
  // -------------------------------------------------------------------------

  /** ACL rows that apply to the item: its own plus inherited ones up to the first inheritance break. */
  private async aclRows(item: Item): Promise<{ rows: AclRow[]; folders: Map<number, ChainFolder> }> {
    const chain = await this.chainFolders(item.chainIds);
    const included: ChainFolder[] = [];
    for (const f of chain) {
      included.push(f);
      if (!f.inherit_permissions) break;
    }
    const rows = await this.db('document_permissions')
      .where((q) => {
        if (item.kind === 'document') q.orWhere('document_id', item.id);
        if (included.length)
          q.orWhereIn(
            'folder_id',
            included.map((f) => f.id),
          );
      })
      .select<AclRow[]>('*');
    const order = new Map(included.map((f, i) => [f.id, i + 1]));
    rows.sort(
      (a, b) =>
        (a.folder_id === null ? 0 : order.get(a.folder_id)!) -
          (b.folder_id === null ? 0 : order.get(b.folder_id)!) || a.id - b.id,
    );
    return { rows, folders: new Map(chain.map((f) => [f.id, f])) };
  }

  private isOwn(item: Item, r: Pick<AclRow, 'folder_id' | 'document_id'>): boolean {
    return item.kind === 'document' ? r.document_id === item.id : r.folder_id === item.id;
  }

  async permissions(p: Principal, kind: ItemKind, uuid: string): Promise<PermissionsDto> {
    const item = await this.item(this.resolver(p), kind, uuid, 'document.manage_permissions');
    return this.permissionsOf(item);
  }

  private async permissionsOf(item: Item): Promise<PermissionsDto> {
    const { rows, folders } = await this.aclRows(item);
    const describe = await describePrincipals(
      this.db,
      rows.map((r) => ({
        user: r.principal_user_id,
        department: r.principal_department_id,
        group: r.principal_group_id,
        role: r.principal_role_id,
      })),
    );
    const grantors = await this.userRefs(rows.map((r) => r.granted_by));
    return {
      inheritPermissions: item.inherit,
      canChangeInheritance: item.kind === 'folder' && !item.isRoot,
      entries: rows.map((r) => {
        const inherited = !this.isOwn(item, r);
        const via = inherited && r.folder_id !== null ? folders.get(r.folder_id) : undefined;
        return {
          id: r.id,
          principal: describe({
            user: r.principal_user_id,
            department: r.principal_department_id,
            group: r.principal_group_id,
            role: r.principal_role_id,
          }),
          permissions: flagsOf(r),
          inherited,
          via: via ? { uuid: via.uuid, name: via.name } : null,
          grantedBy: r.granted_by === null ? null : (grantors.get(r.granted_by) ?? null),
          createdAt: iso(r.created_at)!,
        };
      }),
    };
  }

  private normalise(permissions: DocumentPermission[]): Set<DocumentPermission> {
    const set = new Set(permissions);
    set.add('document.view'); // every grant implies seeing the item
    return set;
  }

  private flagColumns(perms: Set<DocumentPermission>): Record<string, number> {
    return Object.fromEntries(DOCUMENT_PERMISSIONS.map((p) => [ACL_FLAG_COLUMNS[p], perms.has(p) ? 1 : 0]));
  }

  async addPermission(
    actor: Actor,
    kind: ItemKind,
    uuid: string,
    input: { principal: PrincipalInput; permissions: DocumentPermission[] },
  ): Promise<PermissionsDto> {
    const item = await this.item(this.resolver(actor.principal), kind, uuid, 'document.manage_permissions');
    const perms = this.normalise(input.permissions);
    this.assertCanGrant(actor.principal, item, perms);
    const principal = await resolvePrincipal(this.db, input.principal);
    const target = kind === 'document' ? { document_id: item.id } : { folder_id: item.id };
    const existing = await this.db('document_permissions')
      .where(target)
      .where(PRINCIPAL_COLUMN[principal.type], principal.id)
      .first('id');
    if (existing) {
      throw conflict(
        'PERMISSION_EXISTS',
        `${principal.dto.name} already has an entry here; change it instead`,
      );
    }
    await this.db('document_permissions').insert({
      ...target,
      [PRINCIPAL_COLUMN[principal.type]]: principal.id,
      ...this.flagColumns(perms),
      granted_by: actor.principal.userId,
    });
    await this.audit(actor, 'permission.granted', item, {
      principal: principal.dto,
      permissions: [...perms],
    });
    await this.ctx.activity.permissionChanged(actor.principal.userId, item, principal, 'granted');
    return this.permissionsOf(item);
  }

  private async ownEntry(item: Item, id: number): Promise<AclRow> {
    const row = await this.db('document_permissions').where({ id }).first<AclRow | undefined>('*');
    if (!row || !this.isOwn(item, row)) {
      throw notFound('PERMISSION_NOT_FOUND', 'That entry isn’t set on this item (it may be inherited)');
    }
    return row;
  }

  async updatePermission(
    actor: Actor,
    kind: ItemKind,
    uuid: string,
    id: number,
    permissions: DocumentPermission[],
  ): Promise<PermissionsDto> {
    const item = await this.item(this.resolver(actor.principal), kind, uuid, 'document.manage_permissions');
    const row = await this.ownEntry(item, id);
    const perms = this.normalise(permissions);
    // Only newly added permissions need to be held; keeping or removing existing ones is fine.
    const before = new Set(flagsOf(row));
    this.assertCanGrant(
      actor.principal,
      item,
      [...perms].filter((p) => !before.has(p)),
    );
    await this.db('document_permissions').where({ id }).update(this.flagColumns(perms));
    await this.audit(actor, 'permission.changed', item, {
      entryId: id,
      from: [...before],
      to: [...perms],
    });
    const who = principalOf(row);
    if (who) await this.ctx.activity.permissionChanged(actor.principal.userId, item, who, 'changed');
    return this.permissionsOf(item);
  }

  async removePermission(actor: Actor, kind: ItemKind, uuid: string, id: number): Promise<PermissionsDto> {
    const item = await this.item(this.resolver(actor.principal), kind, uuid, 'document.manage_permissions');
    const row = await this.ownEntry(item, id);
    await this.db('document_permissions').where({ id }).delete();
    await this.audit(actor, 'permission.revoked', item, { entryId: id, permissions: flagsOf(row) });
    const who = principalOf(row);
    if (who) await this.ctx.activity.permissionChanged(actor.principal.userId, item, who, 'revoked');
    return this.permissionsOf(item);
  }

  /**
   * Stops or restores inheritance on a folder. When stopping, `copyInherited` first copies the
   * entries the folder currently inherits onto it, so nobody loses access by surprise.
   * Restoring keeps the folder's own entries.
   */
  async setInheritance(
    actor: Actor,
    uuid: string,
    input: { inherit: boolean; copyInherited: boolean },
  ): Promise<PermissionsDto> {
    const item = await this.item(
      this.resolver(actor.principal),
      'folder',
      uuid,
      'document.manage_permissions',
    );
    if (item.isRoot) throw badRequest('ROOT_INHERITANCE', 'Library roots have nothing to inherit from');
    if (item.inherit === input.inherit) return this.permissionsOf(item);

    let copied = 0;
    await this.db.transaction(async (trx) => {
      if (!input.inherit && input.copyInherited) {
        const { rows } = await this.aclRows(item);
        const own = new Map(rows.filter((r) => this.isOwn(item, r)).map((r) => [principalKey(r), r]));
        const merged = new Map<string, { base: AclRow; perms: Set<DocumentPermission> }>();
        for (const r of rows) {
          if (this.isOwn(item, r)) continue;
          const key = principalKey(r);
          const m = merged.get(key) ?? { base: r, perms: new Set(flagsOf(own.get(key) ?? {})) };
          for (const p of flagsOf(r)) m.perms.add(p);
          merged.set(key, m);
        }
        for (const [key, m] of merged) {
          const mine = own.get(key);
          if (mine) {
            await trx('document_permissions').where({ id: mine.id }).update(this.flagColumns(m.perms));
          } else {
            await trx('document_permissions').insert({
              folder_id: item.id,
              principal_user_id: m.base.principal_user_id,
              principal_department_id: m.base.principal_department_id,
              principal_group_id: m.base.principal_group_id,
              principal_role_id: m.base.principal_role_id,
              ...this.flagColumns(m.perms),
              granted_by: actor.principal.userId,
            });
          }
          copied++;
        }
      }
      await trx('folders')
        .where({ id: item.id })
        .update({ inherit_permissions: input.inherit ? 1 : 0 });
    });
    await this.audit(
      actor,
      input.inherit ? 'folder.inheritance_restored' : 'folder.inheritance_stopped',
      item,
      {
        copiedEntries: copied,
      },
    );
    return this.permissionsOf({ ...item, inherit: input.inherit });
  }

  // -------------------------------------------------------------------------
  // Shares
  // -------------------------------------------------------------------------

  /** Shares on the item and on every folder above it (shares ignore inheritance breaks). */
  async shares(p: Principal, kind: ItemKind, uuid: string): Promise<ShareDto[]> {
    const item = await this.item(this.resolver(p), kind, uuid, 'document.view');
    if (!item.perms.has('document.share') && !item.perms.has('document.manage_permissions'))
      throw forbidden();
    return this.sharesOf(p, item);
  }

  private async sharesOf(p: Principal, item: Item): Promise<ShareDto[]> {
    const rows = await this.db('document_shares')
      .whereNull('revoked_at')
      .where((q) => {
        if (item.kind === 'document') q.orWhere('document_id', item.id);
        if (item.chainIds.length) q.orWhereIn('folder_id', item.chainIds);
      })
      .orderBy('created_at', 'desc')
      .select<ShareRow[]>(...SHARE_ROW_COLUMNS);
    const folders = new Map((await this.chainFolders(item.chainIds)).map((f) => [f.id, f]));
    return this.shareDtos(rows, (r) => {
      const own = this.isOwn(item, r);
      const via = !own && r.folder_id !== null ? folders.get(r.folder_id) : undefined;
      return {
        inherited: !own,
        via: via ? { uuid: via.uuid, name: via.name } : null,
        canModify: own && (r.shared_by === p.userId || item.perms.has('document.manage_permissions')),
      };
    });
  }

  private async shareDtos(
    rows: ShareRow[],
    extra: (r: ShareRow) => Pick<ShareDto, 'inherited' | 'via' | 'canModify'>,
  ): Promise<ShareDto[]> {
    const describe = await describePrincipals(
      this.db,
      rows.map((r) => ({
        user: r.target_user_id,
        department: r.target_department_id,
        group: r.target_group_id,
      })),
    );
    const sharers = await this.userRefs(rows.map((r) => r.shared_by));
    const now = new Date();
    return rows.map((r) => ({
      id: r.id,
      recipient: describe({
        user: r.target_user_id,
        department: r.target_department_id,
        group: r.target_group_id,
      }),
      canEdit: Boolean(r.can_edit),
      canDownload: Boolean(r.can_download),
      message: r.message,
      expiresAt: iso(r.expires_at),
      status: isActive(r, now) ? ('active' as const) : ('expired' as const),
      sharedBy: (r.shared_by === null ? undefined : sharers.get(r.shared_by)) ?? null,
      createdAt: iso(r.created_at)!,
      ...extra(r),
    }));
  }

  private assertExpiry(expiresAt: Date | null | undefined): void {
    if (!expiresAt) return;
    const now = Date.now();
    if (expiresAt.getTime() <= now + 60_000) {
      throw badRequest('EXPIRY_IN_PAST', 'The expiry date must be in the future');
    }
    if (expiresAt.getTime() > now + MAX_SHARE_DAYS * 86_400_000) {
      throw badRequest('EXPIRY_TOO_FAR', `Shares can last at most ${MAX_SHARE_DAYS} days`);
    }
  }

  private assertShareFlags(p: Principal, item: Item, canEdit: boolean, canDownload: boolean): void {
    const wanted: DocumentPermission[] = ['document.view'];
    if (canEdit) wanted.push('document.edit');
    if (canDownload) wanted.push('document.download');
    this.assertCanGrant(p, item, wanted);
  }

  async createShares(actor: Actor, input: ShareInput): Promise<ShareDto[]> {
    const p = actor.principal;
    const item = await this.item(this.resolver(p), input.targetType, input.targetUuid, 'document.share');
    this.assertShareFlags(p, item, input.canEdit, input.canDownload);
    this.assertExpiry(input.expiresAt);

    const recipients: ResolvedPrincipal[] = [];
    const seen = new Set<string>();
    for (const r of input.recipients) {
      const resolved = await resolvePrincipal(this.db, r);
      if (resolved.type === 'user' && resolved.id === p.userId) {
        throw badRequest('CANNOT_SHARE_WITH_SELF', 'You already have access to this item');
      }
      const key = `${resolved.type}:${resolved.id}`;
      if (!seen.has(key)) recipients.push(resolved);
      seen.add(key);
    }

    const target = input.targetType === 'document' ? { document_id: item.id } : { folder_id: item.id };
    const values = {
      can_view: 1,
      can_edit: input.canEdit ? 1 : 0,
      can_download: input.canDownload ? 1 : 0,
      expires_at: input.expiresAt ?? null,
      message: input.message ?? null,
    };
    await this.db.transaction(async (trx) => {
      for (const r of recipients) {
        const column = SHARE_TARGET_COLUMN[r.type as keyof typeof SHARE_TARGET_COLUMN];
        // Sharing again with the same person updates your earlier share instead of stacking a new one.
        const mine = await trx('document_shares')
          .where(target)
          .where({ [column]: r.id, shared_by: p.userId })
          .whereNull('revoked_at')
          .first<{ id: number } | undefined>('id');
        if (mine) await trx('document_shares').where({ id: mine.id }).update(values);
        else
          await trx('document_shares').insert({ ...target, [column]: r.id, shared_by: p.userId, ...values });
      }
    });
    for (const r of recipients) {
      await this.audit(actor, 'share.created', item, {
        recipient: r.dto,
        canEdit: input.canEdit,
        canDownload: input.canDownload,
        expiresAt: iso(input.expiresAt ?? null),
      });
    }
    await this.ctx.activity.shared(p.userId, item, recipients, {
      canEdit: input.canEdit,
      message: input.message,
    });
    return this.sharesOf(p, item);
  }

  /** Loads an unrevoked share the actor may change: their own (still holding share) or as a permission manager. */
  private async modifiableShare(actor: Actor, id: number): Promise<{ share: ShareRow; item: Item }> {
    const share = await this.db('document_shares')
      .where({ id })
      .whereNull('revoked_at')
      .first<ShareRow | undefined>(...SHARE_ROW_COLUMNS);
    if (!share) throw notFound('SHARE_NOT_FOUND', 'Share not found');
    const resolver = this.resolver(actor.principal);
    const item =
      share.document_id !== null
        ? await this.itemById(resolver, 'document', share.document_id)
        : await this.itemById(resolver, 'folder', share.folder_id!);
    const allowed =
      item.perms.has('document.manage_permissions') ||
      (share.shared_by === actor.principal.userId && item.perms.has('document.share'));
    if (!allowed)
      throw forbidden('Only the person who shared it or a permission manager can change this share');
    return { share, item };
  }

  async updateShare(
    actor: Actor,
    id: number,
    input: { canEdit?: boolean; canDownload?: boolean; expiresAt?: Date | null },
  ): Promise<ShareDto[]> {
    const { share, item } = await this.modifiableShare(actor, id);
    const canEdit = input.canEdit ?? Boolean(share.can_edit);
    const canDownload = input.canDownload ?? Boolean(share.can_download);
    this.assertShareFlags(actor.principal, item, canEdit, canDownload);
    if (input.expiresAt !== undefined) this.assertExpiry(input.expiresAt);
    await this.db('document_shares')
      .where({ id })
      .update({
        can_edit: canEdit ? 1 : 0,
        can_download: canDownload ? 1 : 0,
        ...(input.expiresAt !== undefined ? { expires_at: input.expiresAt } : {}),
      });
    await this.audit(actor, 'share.changed', item, {
      shareId: id,
      canEdit,
      canDownload,
      ...(input.expiresAt !== undefined ? { expiresAt: iso(input.expiresAt) } : {}),
    });
    return this.sharesOf(actor.principal, item);
  }

  async revokeShare(actor: Actor, id: number): Promise<void> {
    const { item } = await this.modifiableShare(actor, id);
    await this.db('document_shares')
      .where({ id })
      .update({ revoked_at: this.db.fn.now(), revoked_by: actor.principal.userId });
    await this.audit(actor, 'share.revoked', item, { shareId: id });
  }

  // -------------------------------------------------------------------------
  // Sidebar views
  // -------------------------------------------------------------------------

  /** Items someone shared directly with me (or my department/groups) that I don't own. */
  async sharedWithMe(
    p: Principal,
    limit = 200,
  ): Promise<{
    folders: (FolderDto & { share: ShareInfo })[];
    documents: (DocumentDto & { share: ShareInfo })[];
  }> {
    const now = new Date();
    const exists = (column: 'document_id' | 'folder_id', alias: string) =>
      function (this: Knex.QueryBuilder) {
        sharesForPrincipal(
          this.select(1).from('document_shares as s').whereRaw(`s.${column} = ${alias}.id`),
          p,
          now,
        );
      };
    const [folderRows, docRows] = await Promise.all([
      visibleFoldersQuery(this.db, p, now)
        .whereNot('f.owner_id', p.userId)
        .whereExists(exists('folder_id', 'f'))
        .orderBy('f.name')
        .limit(limit)
        .select<FolderRow[]>(...FOLDER_COLUMNS),
      visibleDocumentsQuery(this.db, p, now)
        .whereNot('d.owner_id', p.userId)
        .whereExists(exists('document_id', 'd'))
        .orderBy('d.updated_at', 'desc')
        .limit(limit)
        .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
    ]);

    const shareRows: ShareRow[] =
      folderRows.length || docRows.length
        ? await sharesForPrincipal(this.db('document_shares as s'), p, now)
            .where((w) => {
              if (folderRows.length)
                w.orWhereIn(
                  's.folder_id',
                  folderRows.map((r) => r.id),
                );
              if (docRows.length)
                w.orWhereIn(
                  's.document_id',
                  docRows.map((r) => r.id),
                );
            })
            .orderBy('s.created_at', 'desc')
            .select(...SHARE_ROW_COLUMNS.map((c) => `s.${c}`))
        : [];
    const sharers = await this.userRefs(shareRows.map((r) => r.shared_by));
    // Newest share per item; the strongest flags across all of them.
    const info = new Map<string, ShareInfo>();
    for (const r of shareRows) {
      const key = r.document_id !== null ? `d${r.document_id}` : `f${r.folder_id}`;
      const prev = info.get(key);
      info.set(key, {
        sharedBy: prev?.sharedBy ?? (r.shared_by === null ? undefined : sharers.get(r.shared_by)) ?? null,
        sharedAt: prev?.sharedAt ?? iso(r.created_at)!,
        expiresAt: prev ? latest(prev.expiresAt, iso(r.expires_at)) : iso(r.expires_at),
        canEdit: Boolean(prev?.canEdit) || Boolean(r.can_edit),
        canDownload: Boolean(prev?.canDownload) || Boolean(r.can_download),
      });
    }
    const presenter = this.presenter(this.resolver(p));
    const [folders, documents] = await Promise.all([
      presenter.folders(folderRows),
      presenter.documents(docRows),
    ]);
    const byUuid = (rows: readonly { id: number; uuid: string }[], prefix: string) =>
      new Map(rows.map((r) => [r.uuid, info.get(`${prefix}${r.id}`)!]));
    const fInfo = byUuid(folderRows, 'f');
    const dInfo = byUuid(docRows, 'd');
    return {
      folders: folders.map((f) => ({ ...f, share: fInfo.get(f.uuid)! })),
      documents: documents.map((d) => ({ ...d, share: dInfo.get(d.uuid)! })),
    };
  }

  /** My unrevoked shares, grouped by item (items I can no longer see are left out). */
  async sharedByMe(p: Principal): Promise<{ item: FolderDto | DocumentDto; shares: ShareDto[] }[]> {
    const rows = await this.db('document_shares')
      .where({ shared_by: p.userId })
      .whereNull('revoked_at')
      .orderBy('created_at', 'desc')
      .limit(1000)
      .select<ShareRow[]>(...SHARE_ROW_COLUMNS);
    if (!rows.length) return [];
    const docIds = [...new Set(rows.map((r) => r.document_id).filter((v): v is number => v !== null))];
    const folderIds = [...new Set(rows.map((r) => r.folder_id).filter((v): v is number => v !== null))];
    const [docRows, folderRows] = await Promise.all([
      docIds.length
        ? this.db('documents as d')
            .whereIn('d.id', docIds)
            .whereNull('d.deleted_at')
            .select<DocumentRow[]>(...DOCUMENT_COLUMNS)
        : [],
      folderIds.length
        ? this.db('folders as f')
            .whereIn('f.id', folderIds)
            .whereNull('f.deleted_at')
            .select<FolderRow[]>(...FOLDER_COLUMNS)
        : [],
    ]);
    const presenter = this.presenter(this.resolver(p));
    const [folders, documents] = await Promise.all([
      presenter.folders(folderRows),
      presenter.documents(docRows),
    ]);
    const items = new Map<string, FolderDto | DocumentDto>();
    const ids = new Map<string, string>(); // row key → uuid
    for (const r of folderRows) ids.set(`f${r.id}`, r.uuid);
    for (const r of docRows) ids.set(`d${r.id}`, r.uuid);
    for (const f of folders) items.set(f.uuid, f);
    for (const d of documents) items.set(d.uuid, d);

    const dtos = await this.shareDtos(rows, () => ({ inherited: false, via: null, canModify: true }));
    const grouped = new Map<string, { item: FolderDto | DocumentDto; shares: ShareDto[] }>();
    rows.forEach((r, i) => {
      const uuid = ids.get(r.document_id !== null ? `d${r.document_id}` : `f${r.folder_id}`);
      const item = uuid ? items.get(uuid) : undefined;
      if (!item) return;
      const g = grouped.get(item.uuid) ?? { item, shares: [] };
      g.shares.push(dtos[i]!);
      grouped.set(item.uuid, g);
    });
    return [...grouped.values()];
  }

  // -------------------------------------------------------------------------

  private async userRefs(ids: (number | null)[]): Promise<Map<number, UserRef>> {
    const list = [...new Set(ids.filter((v): v is number => v !== null))];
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
}

function latest(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null; // a share without expiry outlasts all others
  return a > b ? a : b;
}
