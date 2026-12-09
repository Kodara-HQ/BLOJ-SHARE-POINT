import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { isLockExempt, pathIds } from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';
import { visibleDocumentsQuery, visibleFoldersQuery } from '../rbac/visibility.js';
import type { DocumentsService } from './documents.service.js';
import type { FoldersService } from './folders.service.js';
import { LibraryBase, type Actor } from './library.base.js';
import {
  DOCUMENT_COLUMNS,
  findDocument,
  findFolder,
  FOLDER_COLUMNS,
  isDuplicateKey,
  type DocumentDto,
  type DocumentRow,
  type FolderDto,
  type FolderRow,
} from './library.repo.js';
import { firstFreeName } from './names.js';

export interface SearchQuery {
  q?: string;
  types?: string[];
  departmentId?: number;
  tag?: string;
  ownerUuid?: string;
  modifiedFrom?: Date;
  modifiedTo?: Date;
  limit: number;
  offset: number;
}

export interface RecycleItem {
  kind: 'document' | 'folder';
  item: DocumentDto | FolderDto;
  originalLocation: string;
  deletedBy: string | null;
  deletedAt: string;
  purgeAfter: string;
}

/** Escapes LIKE wildcards in user input. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Turns user input into a safe InnoDB boolean-mode query: every word must prefix-match. */
function booleanQuery(q: string): string | null {
  const words = q
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((w) => w.length >= 3);
  return words.length ? words.map((w) => `+${w}*`).join(' ') : null;
}

export class ViewsService extends LibraryBase {
  folders!: FoldersService;
  documents!: DocumentsService;

  // -------------------------------------------------------------------------
  // Sidebar views
  // -------------------------------------------------------------------------

  async recent(p: Principal, limit = 50): Promise<DocumentDto[]> {
    const rows = await visibleDocumentsQuery(this.db, p)
      .join('document_access as a', (j) => j.on('a.document_id', 'd.id').andOnVal('a.user_id', p.userId))
      .orderBy('a.last_accessed_at', 'desc')
      .limit(limit)
      .select<DocumentRow[]>(...DOCUMENT_COLUMNS);
    return this.presenter(this.resolver(p)).documents(rows);
  }

  async myDocuments(p: Principal, limit = 100): Promise<DocumentDto[]> {
    const rows = await visibleDocumentsQuery(this.db, p)
      .where('d.owner_id', p.userId)
      .orderBy('d.updated_at', 'desc')
      .limit(limit)
      .select<DocumentRow[]>(...DOCUMENT_COLUMNS);
    return this.presenter(this.resolver(p)).documents(rows);
  }

  async favourites(p: Principal): Promise<{ folders: FolderDto[]; documents: DocumentDto[] }> {
    const [folderRows, docRows] = await Promise.all([
      visibleFoldersQuery(this.db, p)
        .join('favourites as fav', (j) => j.on('fav.folder_id', 'f.id').andOnVal('fav.user_id', p.userId))
        .orderBy('f.name')
        .select<FolderRow[]>(...FOLDER_COLUMNS),
      visibleDocumentsQuery(this.db, p)
        .join('favourites as fav', (j) => j.on('fav.document_id', 'd.id').andOnVal('fav.user_id', p.userId))
        .orderBy('d.name')
        .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
    ]);
    const presenter = this.presenter(this.resolver(p));
    return { folders: await presenter.folders(folderRows), documents: await presenter.documents(docRows) };
  }

  async setFavourite(p: Principal, kind: 'document' | 'folder', uuid: string, on: boolean): Promise<void> {
    const resolver = this.resolver(p);
    const row =
      kind === 'document'
        ? (await this.documentFor(resolver, uuid, 'document.view')).row
        : (await this.folderFor(resolver, uuid, 'document.view')).row;
    const column = kind === 'document' ? 'document_id' : 'folder_id';
    if (on) {
      await this.db('favourites')
        .insert({ user_id: p.userId, [column]: row.id })
        .onConflict()
        .ignore();
    } else {
      await this.db('favourites')
        .where({ user_id: p.userId, [column]: row.id })
        .delete();
    }
  }

  // -------------------------------------------------------------------------
  // Search (always permission-filtered by the SQL visibility predicate)
  // -------------------------------------------------------------------------

  async search(p: Principal, s: SearchQuery) {
    const docs = visibleDocumentsQuery(this.db, p);
    const term = s.q?.trim();
    if (term) {
      const like = `%${likeEscape(term)}%`;
      const boolean = booleanQuery(term);
      docs.where((w) => {
        w.where('d.name', 'like', like);
        if (boolean) w.orWhereRaw('MATCH (d.name, d.description) AGAINST (? IN BOOLEAN MODE)', [boolean]);
      });
    }
    if (s.types?.length) docs.whereIn('d.extension', s.types);
    if (s.departmentId) docs.where('d.department_id', s.departmentId);
    if (s.tag) {
      docs.whereExists((q) =>
        q
          .select('dt.document_id')
          .from('document_tags as dt')
          .join('tags as t', 't.id', 'dt.tag_id')
          .whereRaw('dt.document_id = d.id')
          .where('t.name', s.tag!),
      );
    }
    if (s.ownerUuid) {
      docs.whereIn('d.owner_id', (q) => q.select('id').from('users').where({ uuid: s.ownerUuid }));
    }
    if (s.modifiedFrom) docs.where('d.updated_at', '>=', s.modifiedFrom);
    if (s.modifiedTo) docs.where('d.updated_at', '<', s.modifiedTo);

    const total = Number(
      ((await docs.clone().count<{ n: number }[]>({ n: '*' })) as { n: number }[])[0]?.n ?? 0,
    );
    const rows = await docs
      .orderBy('d.updated_at', 'desc')
      .orderBy('d.id', 'desc')
      .limit(s.limit)
      .offset(s.offset)
      .select<DocumentRow[]>(...DOCUMENT_COLUMNS);

    // Folders match by name only, and only on the first page of a plain text search.
    let folderRows: FolderRow[] = [];
    if (
      term &&
      s.offset === 0 &&
      !s.types?.length &&
      !s.tag &&
      !s.ownerUuid &&
      !s.modifiedFrom &&
      !s.modifiedTo
    ) {
      const q = visibleFoldersQuery(this.db, p)
        .whereNotNull('f.parent_id')
        .where('f.name', 'like', `%${likeEscape(term)}%`);
      if (s.departmentId) q.where('f.department_id', s.departmentId);
      folderRows = await q
        .orderBy('f.name')
        .limit(20)
        .select<FolderRow[]>(...FOLDER_COLUMNS);
    }
    const presenter = this.presenter(this.resolver(p));
    return {
      documents: await presenter.documents(rows),
      folders: await presenter.folders(folderRows),
      total,
    };
  }

  // -------------------------------------------------------------------------
  // Recycle Bin
  // -------------------------------------------------------------------------

  async recycleBin(p: Principal): Promise<RecycleItem[]> {
    const days = await this.recycleDays();
    // Candidates: everything deleted; the policy engine decides what this user may restore.
    const [docRows, folderRows] = await Promise.all([
      this.db('documents as d')
        .whereNotNull('d.deleted_at')
        .orderBy('d.deleted_at', 'desc')
        .limit(1000)
        .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
      this.db('folders as f')
        .whereNotNull('f.deleted_at')
        .orderBy('f.deleted_at', 'desc')
        .limit(1000)
        .select<FolderRow[]>(...FOLDER_COLUMNS),
    ]);
    const resolver = this.resolver(p);
    const presenter = this.presenter(resolver);
    const [docPerms, folderPerms] = await Promise.all([
      resolver.forDocuments(docRows),
      resolver.forFolders(folderRows),
    ]);
    const restorableDocs = docRows.filter((r) => docPerms.get(r.id)?.has('document.restore'));
    const restorableFolders = folderRows.filter((r) => folderPerms.get(r.id)?.has('document.restore'));
    const [docs, folders] = await Promise.all([
      presenter.documents(restorableDocs, docPerms),
      presenter.folders(restorableFolders, folderPerms),
    ]);

    const parentIds = [
      ...restorableDocs.map((r) => r.folder_id),
      ...restorableFolders.map((r) => r.parent_id).filter((v): v is number => v !== null),
    ];
    const locations = await this.locationNames(parentIds);
    const deleters = await this.userNames([...restorableDocs, ...restorableFolders].map((r) => r.deleted_by));

    const items: RecycleItem[] = [
      ...restorableDocs.map((r, i) => ({
        kind: 'document' as const,
        item: docs[i]!,
        originalLocation: locations.get(r.folder_id) ?? '',
        deletedBy: r.deleted_by === null ? null : (deleters.get(r.deleted_by) ?? null),
        deletedAt: new Date(r.deleted_at!).toISOString(),
        purgeAfter: (
          r.purge_after ?? new Date(new Date(r.deleted_at!).getTime() + days * 86_400_000)
        ).toISOString(),
      })),
      ...restorableFolders.map((r, i) => ({
        kind: 'folder' as const,
        item: folders[i]!,
        originalLocation: r.parent_id === null ? '' : (locations.get(r.parent_id) ?? ''),
        deletedBy: r.deleted_by === null ? null : (deleters.get(r.deleted_by) ?? null),
        deletedAt: new Date(r.deleted_at!).toISOString(),
        purgeAfter: new Date(new Date(r.deleted_at!).getTime() + days * 86_400_000).toISOString(),
      })),
    ];
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** "Finance / Budgets / 2026" for each folder id. */
  private async locationNames(folderIds: number[]): Promise<Map<number, string>> {
    const unique = [...new Set(folderIds)];
    if (!unique.length) return new Map();
    const folders = await this.db('folders')
      .whereIn('id', unique)
      .select<{ id: number; path: string }[]>('id', 'path');
    const allIds = [...new Set(folders.flatMap((f) => pathIds(f.path)))];
    const names = await this.db('folders as f')
      .leftJoin('departments as dep', 'dep.id', 'f.department_id')
      .whereIn('f.id', allIds)
      .select<
        { id: number; name: string; parent_id: number | null; library_type: string; dept: string | null }[]
      >('f.id', 'f.name', 'f.parent_id', 'f.library_type', 'dep.name as dept');
    const byId = new Map(names.map((n) => [n.id, n]));
    const label = (id: number) => {
      const n = byId.get(id);
      if (!n) return '?';
      if (n.parent_id !== null) return n.name;
      return n.library_type === 'company'
        ? 'Company documents'
        : n.library_type === 'personal'
          ? 'My files'
          : (n.dept ?? n.name);
    };
    return new Map(folders.map((f) => [f.id, pathIds(f.path).map(label).join(' / ')]));
  }

  private async userNames(ids: (number | null)[]): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((v): v is number => v !== null))];
    if (!unique.length) return new Map();
    const rows = await this.db('users')
      .whereIn('id', unique)
      .select<{ id: number; first_name: string; last_name: string }[]>('id', 'first_name', 'last_name');
    return new Map(rows.map((r) => [r.id, `${r.first_name} ${r.last_name}`]));
  }

  async restore(actor: Actor, kind: 'document' | 'folder', uuid: string): Promise<void> {
    const resolver = this.resolver(actor.principal);
    if (kind === 'document') {
      const row = await findDocument(this.db, { uuid });
      if (!row || row.deleted_at === null)
        throw notFound('DOCUMENT_NOT_FOUND', 'Item not found in the Recycle Bin');
      const perms = await resolver.document(row);
      if (!perms.has('document.restore'))
        throw notFound('DOCUMENT_NOT_FOUND', 'Item not found in the Recycle Bin');
      const folderId = (await this.folders.isGone(row.folder_id))
        ? (await this.folders.rootOf((await findFolder(this.db, { id: row.folder_id }))!)).id
        : row.folder_id;
      const folder = (await findFolder(this.db, { id: folderId }))!;
      await this.restoreWithFreeName(
        'documents',
        row.id,
        row.name,
        { folder_id: folderId, department_id: folder.department_id },
        'uq_documents_folder_name',
        { folder_id: folderId },
      );
      await this.documents.audit(actor, 'document.restored', row, { folder: folder.uuid });
    } else {
      const row = await findFolder(this.db, { uuid });
      if (!row || row.deleted_at === null)
        throw notFound('FOLDER_NOT_FOUND', 'Item not found in the Recycle Bin');
      const perms = await resolver.folder(row);
      if (!perms.has('document.restore'))
        throw notFound('FOLDER_NOT_FOUND', 'Item not found in the Recycle Bin');
      if (row.parent_id !== null && (await this.folders.isGone(row.parent_id))) {
        // The original parent is gone: move the folder (and its subtree) under the library root.
        const root = await this.folders.rootOf(row);
        await this.folders.relocate(row, root, { deleted_at: null, deleted_by: null });
      } else {
        await this.restoreWithFreeName('folders', row.id, row.name, {}, 'uq_folders_sibling_name', {
          parent_id: row.parent_id,
        });
      }
      await this.folders.audit(actor, 'folder.restored', row);
    }
  }

  private async restoreWithFreeName(
    table: 'documents' | 'folders',
    id: number,
    name: string,
    extra: Record<string, unknown>,
    key: string,
    siblings: Record<string, unknown>,
  ): Promise<void> {
    const reset =
      table === 'documents'
        ? { deleted_at: null, deleted_by: null, purge_after: null }
        : { deleted_at: null, deleted_by: null };
    let candidate = name;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        await this.db(table)
          .where({ id })
          .update({ ...reset, ...extra, name: candidate });
        return;
      } catch (err) {
        if (!isDuplicateKey(err, key)) throw err;
        const taken = (await this.db(table)
          .where(siblings)
          .whereNull('deleted_at')
          .pluck('name')) as string[];
        candidate = firstFreeName(name, taken, 1);
      }
    }
    throw conflict('NAME_CONFLICT', 'Could not find a free name to restore the item');
  }

  /** Permanently deletes an item (Super/Company Administrators only). Blobs go after the commit. */
  async purge(actor: Actor, kind: 'document' | 'folder', uuid: string): Promise<void> {
    if (!isLockExempt(actor.principal)) throw forbidden('Only administrators can delete items permanently');
    await this.purgeItem(kind, uuid, {
      actorId: actor.principal.userId,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
    });
  }

  /**
   * Permanent delete with no permission check: the caller already decided (an administrator's
   * purge above, or the recycle-bin job once the retention period is over).
   */
  async purgeItem(
    kind: 'document' | 'folder',
    uuid: string,
    by: { actorId: number | null; ip?: string | null; userAgent?: string | null; reason?: string },
  ): Promise<void> {
    const blobs: string[] = [];
    let label = '';
    let entityId = 0;
    await this.db.transaction(async (trx) => {
      let docIds: number[];
      let folderIds: number[] = [];
      if (kind === 'document') {
        const row = await findDocument(trx, { uuid });
        if (!row || row.deleted_at === null)
          throw notFound('DOCUMENT_NOT_FOUND', 'Item not found in the Recycle Bin');
        docIds = [row.id];
        label = row.name;
        entityId = row.id;
      } else {
        const row = await findFolder(trx, { uuid });
        if (!row || row.deleted_at === null)
          throw notFound('FOLDER_NOT_FOUND', 'Item not found in the Recycle Bin');
        const subtree = await trx('folders')
          .where('path', 'like', `${row.path}%`)
          .select<{ id: number; depth: number }[]>('id', 'depth');
        folderIds = subtree.sort((a, b) => b.depth - a.depth).map((f) => f.id);
        docIds = (await trx('documents').whereIn('folder_id', folderIds).pluck('id')) as number[];
        label = row.name;
        entityId = row.id;
      }
      if (docIds.length) {
        const approvals = await trx('approvals').whereIn('document_id', docIds).first('id');
        if (approvals) {
          throw conflict(
            'HAS_APPROVAL_HISTORY',
            'Documents with approval history are kept for the record and can’t be purged',
          );
        }
        blobs.push(
          ...((await trx('document_versions')
            .whereIn('document_id', docIds)
            .pluck('storage_path')) as string[]),
        );
        await trx('favourites').whereIn('document_id', docIds).delete();
        await trx('document_permissions').whereIn('document_id', docIds).delete();
        await trx('document_shares').whereIn('document_id', docIds).delete();
        await trx('documents').whereIn('id', docIds).update({ current_version_id: null });
        await trx('document_versions').whereIn('document_id', docIds).delete();
        await trx('documents').whereIn('id', docIds).delete();
      }
      if (folderIds.length) {
        await trx('favourites').whereIn('folder_id', folderIds).delete();
        await trx('document_permissions').whereIn('folder_id', folderIds).delete();
        await trx('document_shares').whereIn('folder_id', folderIds).delete();
        // Deepest first so parent foreign keys are satisfied.
        for (const id of folderIds) await trx('folders').where({ id }).delete();
      }
    });
    for (const blob of blobs) {
      await this.ctx.storage
        .deleteBlob(blob)
        .catch((err: unknown) => this.ctx.logger.error({ err, blob }, 'Failed to delete purged blob'));
    }
    await this.ctx.audit.record({
      actorId: by.actorId,
      action: `${kind}.purged`,
      entityType: kind,
      entityId,
      entityLabel: label,
      ip: by.ip ?? null,
      userAgent: by.userAgent ?? null,
      details: { uuid, blobs: blobs.length, ...(by.reason ? { reason: by.reason } : {}) },
    });
  }

  // -------------------------------------------------------------------------
  // Tags and categories
  // -------------------------------------------------------------------------

  async tags(q?: string): Promise<string[]> {
    const query = this.db('tags').orderBy('name').limit(50);
    if (q) query.where('name', 'like', `${likeEscape(q)}%`);
    return (await query.pluck('name')) as string[];
  }

  async categories(): Promise<{ id: number; name: string; description: string | null }[]> {
    return this.db('categories').orderBy('name').select('id', 'name', 'description');
  }

  // -------------------------------------------------------------------------
  // Transfer ownership (Super Admin) — docs/03 "Personal libraries"
  // -------------------------------------------------------------------------

  async transferOwnership(actor: Actor, fromUuid: string, toUuid: string) {
    if (!actor.principal.roles.some((r) => r.code === 'super_admin')) throw forbidden();
    const [from, to] = await Promise.all([
      this.db('users')
        .where({ uuid: fromUuid })
        .first<{ id: number; first_name: string; last_name: string } | undefined>(
          'id',
          'first_name',
          'last_name',
        ),
      this.db('users')
        .where({ uuid: toUuid })
        .first<{ id: number; status: string } | undefined>('id', 'status'),
    ]);
    if (!from || !to) throw notFound('USER_NOT_FOUND', 'User not found');
    if (from.id === to.id) throw conflict('SAME_USER', 'Choose a different user to receive the documents');
    if (to.status !== 'active')
      throw conflict('USER_NOT_ACTIVE', 'Documents can only be transferred to an active user');

    await this.folders.ensureRoots(to.id);
    const fromRoot = await this.db('folders as f')
      .where('f.root_key', `personal:${from.id}`)
      .first<FolderRow | undefined>(...FOLDER_COLUMNS);
    const toRoot = (await this.db('folders as f')
      .where('f.root_key', `personal:${to.id}`)
      .first<FolderRow>(...FOLDER_COLUMNS))!;
    let moved = { folders: 0, documents: 0 };
    if (fromRoot) {
      const holder = await this.folders.insertFolder(
        this.db,
        toRoot,
        {
          name: `From ${from.first_name} ${from.last_name}`,
          ownerId: to.id,
          createdBy: actor.principal.userId,
        },
        true,
      );
      moved = await this.db.transaction(async (trx) => {
        const children = await trx('folders')
          .where({ parent_id: fromRoot.id })
          .select<{ id: number; path: string }[]>('id', 'path');
        for (const c of children) {
          const newPrefix = `${holder.path}${c.id}/`;
          await trx('folders').where({ id: c.id }).update({ parent_id: holder.id });
          await trx.raw(
            'UPDATE folders SET path = CONCAT(?, SUBSTRING(path, ?)), depth = depth + 1 WHERE path LIKE ?',
            [newPrefix, c.path.length + 1, `${c.path}%`],
          );
        }
        await trx('documents').where({ folder_id: fromRoot.id }).update({ folder_id: holder.id });
        const folders = await trx('folders')
          .where('path', 'like', `${holder.path}%`)
          .whereNot('id', holder.id)
          .update({ owner_id: to.id });
        const documents = await trx.raw(
          'UPDATE documents d JOIN folders f ON f.id = d.folder_id SET d.owner_id = ? WHERE f.path LIKE ?',
          [to.id, `${holder.path}%`],
        );
        return { folders, documents: (documents as [{ affectedRows: number }])[0].affectedRows };
      });
    }
    await this.ctx.audit.record({
      actorId: actor.principal.userId,
      action: 'user.ownership_transferred',
      entityType: 'user',
      entityId: from.id,
      entityLabel: `${from.first_name} ${from.last_name}`,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { from: fromUuid, to: toUuid, ...moved },
    });
    return moved;
  }

  // -------------------------------------------------------------------------
  // Delete a user (Super Admin) — docs/03 §14
  // -------------------------------------------------------------------------

  /**
   * Permanently deletes a deactivated account. Everything they own (My Documents, items in
   * department and company libraries, Recycle Bin items) goes to `toUuid` first; access entries
   * and shares addressed to them are removed; history rows keep their entries and show a
   * deleted user. Refused while they still have approval work in progress.
   */
  async deleteUser(actor: Actor, uuid: string, toUuid: string): Promise<void> {
    if (!actor.principal.roles.some((r) => r.code === 'super_admin')) {
      throw forbidden('Only a Super Administrator can delete accounts');
    }
    const user = await this.db('users').where({ uuid }).first<
      | {
          id: number;
          status: string;
          first_name: string;
          last_name: string;
          email: string;
          employee_id: string;
        }
      | undefined
    >('id', 'status', 'first_name', 'last_name', 'email', 'employee_id');
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    if (user.id === actor.principal.userId)
      throw conflict('CANNOT_DELETE_SELF', 'You can’t delete your own account');
    if (user.status !== 'deactivated') {
      throw conflict('USER_ACTIVE', 'Deactivate the account first, then delete it');
    }
    const openApproval = await this.db('approvals')
      .where({ submitted_by: user.id })
      .whereIn('status', ['in_progress', 'changes_requested'])
      .first('id');
    const openStep = await this.db('approval_steps as s')
      .join('approvals as a', 'a.id', 's.approval_id')
      .where('s.approver_user_id', user.id)
      .whereIn('a.status', ['in_progress', 'changes_requested'])
      .whereIn('s.status', ['waiting', 'pending'])
      .first('s.id');
    const template = await this.db('approval_workflow_steps')
      .where({ approver_user_id: user.id })
      .first('id');
    if (openApproval || openStep || template) {
      throw conflict(
        'HAS_APPROVAL_WORK',
        template
          ? 'An approval workflow names this person as an approver. Change the workflow first.'
          : 'This person still has approvals in progress. Finish, reassign or cancel them first.',
      );
    }

    // Moves My Documents into the receiver's library and checks the receiver (active, not the same).
    const moved = await this.transferOwnership(actor, uuid, toUuid);
    const to = (await this.db('users').where({ uuid: toUuid }).first<{ id: number }>('id'))!;

    await this.db.transaction(async (trx) => {
      // Anything else they own, live or in the Recycle Bin, now belongs to the receiver.
      const documents = await trx('documents').where({ owner_id: user.id }).update({ owner_id: to.id });
      const root = await trx('folders')
        .where({ root_key: `personal:${user.id}` })
        .first<{ id: number } | undefined>('id');
      if (root) {
        await trx('favourites').where({ folder_id: root.id }).delete();
        await trx('document_permissions').where({ folder_id: root.id }).delete();
        await trx('document_shares').where({ folder_id: root.id }).delete();
        await trx('folders').where({ id: root.id }).delete();
      }
      const folders = await trx('folders').where({ owner_id: user.id }).update({ owner_id: to.id });
      await trx('document_permissions').where({ principal_user_id: user.id }).delete();
      await trx('document_shares').where({ target_user_id: user.id }).delete();
      // Finished approvals keep their steps; only the person link goes.
      await trx('approval_steps').where({ approver_user_id: user.id }).update({ approver_user_id: null });
      await trx('users').where({ id: user.id }).delete();
      await this.ctx.audit.record(
        {
          actorId: actor.principal.userId,
          action: 'user.deleted',
          entityType: 'user',
          entityId: user.id,
          entityLabel: `${user.first_name} ${user.last_name} (${user.employee_id})`,
          ip: actor.meta.ip,
          userAgent: actor.meta.userAgent,
          details: {
            employeeId: user.employee_id,
            email: user.email,
            transferredTo: toUuid,
            personalLibrary: moved,
            otherDocuments: documents,
            otherFolders: folders,
          },
        },
        trx,
      );
    });
  }
}
