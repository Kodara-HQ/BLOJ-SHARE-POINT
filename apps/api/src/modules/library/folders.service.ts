import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { pathIds, type LibraryType } from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';
import type { DocumentsService } from './documents.service.js';
import { LibraryBase, MAX_FOLDER_DEPTH, MAX_PATH_LENGTH, type Actor } from './library.base.js';
import {
  DOCUMENT_COLUMNS,
  FOLDER_COLUMNS,
  isDuplicateKey,
  type DocumentRow,
  type FolderDto,
  type FolderRow,
} from './library.repo.js';
import { firstFreeName, nameProblem } from './names.js';
import type { PermissionResolver } from './permissions.js';
import { visibleDocumentsQuery, visibleFoldersQuery } from '../rbac/visibility.js';

export const PERSONAL_ROOT_NAME = 'My files';
export const COMPANY_ROOT_NAME = 'Company documents';

/** Most items a single folder copy may create (keeps a request bounded). */
export const MAX_COPY_ITEMS = 500;

export interface LibraryDto {
  type: LibraryType;
  name: string;
  root: FolderDto;
}

export interface ChildrenQuery {
  sort: 'name' | 'modifiedAt' | 'size' | 'owner' | 'type';
  order: 'asc' | 'desc';
  types?: string[];
  limit: number;
  offset: number;
}

const nameConflict = () => conflict('NAME_CONFLICT', 'An item with this name already exists in that folder');

export function assertName(name: string): void {
  const problem = nameProblem(name);
  if (problem) throw badRequest('INVALID_NAME', problem);
}

export class FoldersService extends LibraryBase {
  documents!: DocumentsService;

  // -------------------------------------------------------------------------
  // Library roots
  // -------------------------------------------------------------------------

  /** Owner of shared (company/department) roots: the longest-standing active Super Administrator. */
  /**
   * Owner of the company and department library roots: the first active Super Administrator.
   * Never the caller: the owner rule would give whoever opened the app first full rights over
   * every department's library.
   */
  private async systemOwnerId(): Promise<number | null> {
    const row = await this.db('users as u')
      .join('user_roles as ur', 'ur.user_id', 'u.id')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where({ 'r.code': 'super_admin', 'u.status': 'active' })
      .orderBy('u.id')
      .first<{ id: number } | undefined>('u.id');
    return row?.id ?? null;
  }

  private async ensureRoot(
    library: LibraryType,
    name: string,
    ownerId: number,
    departmentId: number | null,
  ): Promise<void> {
    await this.db.transaction(async (trx) => {
      const [id] = await trx('folders')
        .insert({
          uuid: randomUUID(),
          name,
          parent_id: null,
          library_type: library,
          department_id: departmentId,
          owner_id: ownerId,
          path: '/pending/',
          depth: 0,
        })
        .onConflict()
        .ignore();
      if (id)
        await trx('folders')
          .where({ id })
          .update({ path: `/${id}/` });
    });
  }

  /** Creates any missing library roots (idempotent and safe under concurrency via uq_folders_root_key). */
  async ensureRoots(userId: number): Promise<void> {
    const existing = new Set(
      (await this.db('folders').whereNotNull('root_key').pluck('root_key')) as string[],
    );
    if (!existing.has(`personal:${userId}`)) {
      await this.ensureRoot('personal', PERSONAL_ROOT_NAME, userId, null);
    }
    const departments = await this.db('departments')
      .where({ is_active: 1 })
      .select<{ id: number; name: string }[]>('id', 'name');
    const missingDepartments = departments.filter((d) => !existing.has(`department:${d.id}`));
    if (!existing.has('company') || missingDepartments.length) {
      const owner = await this.systemOwnerId();
      if (owner === null) {
        this.ctx.logger.warn('No active Super Administrator: shared library roots are not created yet');
        return;
      }
      if (!existing.has('company')) await this.ensureRoot('company', COMPANY_ROOT_NAME, owner, null);
      for (const d of missingDepartments) await this.ensureRoot('department', d.name, owner, d.id);
    }
  }

  async libraries(p: Principal): Promise<LibraryDto[]> {
    await this.ensureRoots(p.userId);
    const rows = await this.db('folders as f')
      .leftJoin('departments as dep', 'dep.id', 'f.department_id')
      .where((q) =>
        q
          .where('f.root_key', `personal:${p.userId}`)
          .orWhere('f.root_key', 'company')
          .orWhere((d) => d.where('f.library_type', 'department').where('dep.is_active', 1)),
      )
      .whereNull('f.parent_id')
      .whereNull('f.deleted_at')
      .orderByRaw("FIELD(f.library_type, 'personal', 'company', 'department'), dep.name")
      .select<(FolderRow & { department_name: string | null })[]>(
        ...FOLDER_COLUMNS,
        'dep.name as department_name',
      );
    const resolver = this.resolver(p);
    const dtos = await this.presenter(resolver).folders(rows);
    const byUuid = new Map(rows.map((r) => [r.uuid, r]));
    // Department libraries are listed only to people who can open them (their own department,
    // Super Admin, or someone given access by an explicit permission).
    const visible = dtos.filter(
      (root) => root.library !== 'department' || root.effectivePermissions.includes('document.view'),
    );
    return visible.map((root) => {
      const row = byUuid.get(root.uuid)!;
      return {
        type: root.library,
        name:
          root.library === 'personal'
            ? PERSONAL_ROOT_NAME
            : root.library === 'company'
              ? COMPANY_ROOT_NAME
              : (row.department_name ?? root.name),
        root,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /** The folder, its visible ancestors (root first) and the library it belongs to. */
  async get(p: Principal, uuid: string) {
    const resolver = this.resolver(p);
    const { row, perms } = await this.folderFor(resolver, uuid, 'document.view');
    const ancestorIds = pathIds(row.path).slice(0, -1);
    const ancestors = ancestorIds.length
      ? await this.db('folders as f')
          .whereIn('f.id', ancestorIds)
          .select<FolderRow[]>(...FOLDER_COLUMNS)
      : [];
    const ancestorPerms = await resolver.forFolders(ancestors);
    const byId = new Map(ancestors.map((a) => [a.id, a]));
    // Show the chain only from the last ancestor the user can't see (no names leak).
    const breadcrumb: { uuid: string; name: string }[] = [];
    for (const id of ancestorIds) {
      const a = byId.get(id);
      if (!a || !ancestorPerms.get(id)?.has('document.view')) {
        breadcrumb.length = 0;
        continue;
      }
      breadcrumb.push({ uuid: a.uuid, name: await this.displayName(a, p) });
    }
    const [folder] = await this.presenter(resolver).folders([row], new Map([[row.id, perms]]));
    folder!.name = await this.displayName(row, p);
    return { folder: folder!, breadcrumb };
  }

  private async displayName(row: FolderRow, p: Principal): Promise<string> {
    if (row.parent_id !== null) return row.name;
    if (row.library_type === 'personal') return row.owner_id === p.userId ? PERSONAL_ROOT_NAME : row.name;
    if (row.library_type === 'company') return COMPANY_ROOT_NAME;
    const dept = await this.db('departments')
      .where({ id: row.department_id })
      .first<{ name: string }>('name');
    return dept?.name ?? row.name;
  }

  async children(p: Principal, uuid: string, q: ChildrenQuery) {
    const resolver = this.resolver(p);
    const { row } = await this.folderFor(resolver, uuid, 'document.view');
    const dir = q.order;

    const folderRows = await visibleFoldersQuery(this.db, p)
      .where('f.parent_id', row.id)
      .orderBy(
        q.sort === 'modifiedAt' ? 'f.updated_at' : 'f.name',
        q.sort === 'modifiedAt' ? dir : q.sort === 'name' ? dir : 'asc',
      )
      .limit(1000)
      .select<FolderRow[]>(...FOLDER_COLUMNS);

    const docs = visibleDocumentsQuery(this.db, p).where('d.folder_id', row.id);
    if (q.types?.length) docs.whereIn('d.extension', q.types);
    const total = Number(
      ((await docs.clone().count<{ n: number }[]>({ n: '*' })) as { n: number }[])[0]?.n ?? 0,
    );
    const sortColumn = {
      name: 'd.name',
      modifiedAt: 'd.updated_at',
      size: 'd.size_bytes',
      owner: 'owner_sort',
      type: 'd.extension',
    }[q.sort];
    if (q.sort === 'owner') {
      docs
        .join('users as ou', 'ou.id', 'd.owner_id')
        .select(this.db.raw("CONCAT(ou.first_name, ' ', ou.last_name) AS owner_sort"));
    }
    const documentRows = await docs
      .orderBy(sortColumn, dir)
      .orderBy('d.id', 'asc')
      .limit(q.limit)
      .offset(q.offset)
      .select<DocumentRow[]>(...DOCUMENT_COLUMNS);

    const presenter = this.presenter(resolver);
    const [folders, documents] = await Promise.all([
      presenter.folders(folderRows),
      presenter.documents(documentRows),
    ]);
    return { folders, documents, totalDocuments: total };
  }

  // -------------------------------------------------------------------------
  // Changes
  // -------------------------------------------------------------------------

  /** Inserts a child folder with the correct path. Retries numbered names when `autoRename`. */
  async insertFolder(
    trx: Knex,
    parent: FolderRow,
    values: { name: string; description?: string | null; ownerId: number; createdBy: number },
    autoRename = false,
  ): Promise<FolderRow> {
    if (parent.depth + 1 > MAX_FOLDER_DEPTH) {
      throw badRequest('FOLDER_TOO_DEEP', `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep`);
    }
    let name = values.name;
    for (let attempt = 0; ; attempt++) {
      try {
        return await trx.transaction(async (t) => {
          const [id] = await t('folders').insert({
            uuid: randomUUID(),
            name,
            parent_id: parent.id,
            library_type: parent.library_type,
            department_id: parent.department_id,
            owner_id: values.ownerId,
            path: '/pending/',
            depth: parent.depth + 1,
            description: values.description ?? null,
            created_by: values.createdBy,
          });
          const path = `${parent.path}${id}/`;
          if (path.length > MAX_PATH_LENGTH) throw badRequest('FOLDER_TOO_DEEP', 'Folder path is too long');
          await t('folders').where({ id }).update({ path });
          return (await t('folders as f')
            .where('f.id', id)
            .first<FolderRow>(...FOLDER_COLUMNS))!;
        });
      } catch (err) {
        if (!isDuplicateKey(err, 'uq_folders_sibling_name')) throw err;
        if (!autoRename || attempt >= 20) throw nameConflict();
        const taken = (await trx('folders')
          .where({ parent_id: parent.id })
          .whereNull('deleted_at')
          .pluck('name')) as string[];
        name = firstFreeName(values.name, taken, 1);
      }
    }
  }

  async create(actor: Actor, input: { parentUuid: string; name: string; description?: string | null }) {
    assertName(input.name);
    const resolver = this.resolver(actor.principal);
    const { row: parent } = await this.folderFor(resolver, input.parentUuid, 'document.upload');
    const folder = await this.insertFolder(this.db, parent, {
      name: input.name,
      description: input.description,
      ownerId: actor.principal.userId,
      createdBy: actor.principal.userId,
    });
    await this.audit(actor, 'folder.created', folder, { parent: parent.uuid });
    const [dto] = await this.presenter(this.resolver(actor.principal)).folders([folder]);
    return dto!;
  }

  async update(
    actor: Actor,
    uuid: string,
    input: {
      name?: string;
      description?: string | null;
      isConfidential?: boolean;
      inheritPermissions?: boolean;
    },
  ) {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.folderFor(resolver, uuid, 'document.view');
    const changes: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== row.name) {
      if (row.parent_id === null) throw forbidden('Library roots can’t be renamed');
      if (!perms.has('document.rename')) throw forbidden();
      assertName(input.name);
      changes.name = input.name;
    }
    if (input.description !== undefined && input.description !== row.description) {
      if (!perms.has('document.edit') && !perms.has('document.rename')) throw forbidden();
      changes.description = input.description;
    }
    const flag = (v: boolean | undefined, current: number) => v !== undefined && v !== Boolean(current);
    if (
      flag(input.isConfidential, row.is_confidential) ||
      flag(input.inheritPermissions, row.inherit_permissions)
    ) {
      if (!perms.has('document.manage_permissions')) throw forbidden();
      if (row.parent_id === null && input.inheritPermissions === false) {
        throw badRequest('ROOT_INHERITANCE', 'Library roots have nothing to inherit from');
      }
      if (input.isConfidential !== undefined) changes.is_confidential = input.isConfidential ? 1 : 0;
      if (input.inheritPermissions !== undefined)
        changes.inherit_permissions = input.inheritPermissions ? 1 : 0;
    }
    if (Object.keys(changes).length) {
      try {
        await this.db('folders').where({ id: row.id }).update(changes);
      } catch (err) {
        if (isDuplicateKey(err, 'uq_folders_sibling_name')) throw nameConflict();
        throw err;
      }
      await this.audit(actor, 'folder.updated', row, {
        changes: Object.keys(changes),
        ...(changes.name ? { from: row.name, to: changes.name } : {}),
      });
    }
    return (await this.get(actor.principal, uuid)).folder;
  }

  async remove(actor: Actor, uuid: string) {
    const resolver = this.resolver(actor.principal);
    const { row } = await this.folderFor(resolver, uuid, 'document.delete');
    if (row.parent_id === null) throw forbidden('Library roots can’t be deleted');
    await this.assertNoLockedDocuments(actor.principal, row, 'deleted');
    await this.db('folders')
      .where({ id: row.id })
      .update({ deleted_at: new Date(), deleted_by: actor.principal.userId });
    await this.ctx.activity.itemDeleted(
      actor.principal.userId,
      { kind: 'folder', ...row },
      row.owner_id,
      row.parent_id!,
    );
    await this.db('favourites').where({ folder_id: row.id }).delete();
    await this.audit(actor, 'folder.deleted', row);
  }

  async move(actor: Actor, uuid: string, targetUuid: string) {
    const resolver = this.resolver(actor.principal);
    const { row } = await this.folderFor(resolver, uuid, 'document.move');
    if (row.parent_id === null) throw forbidden('Library roots can’t be moved');
    const { row: target } = await this.folderFor(resolver, targetUuid, 'document.upload');
    if (target.id === row.parent_id) return (await this.get(actor.principal, uuid)).folder;
    if (target.path.startsWith(row.path)) {
      throw badRequest('MOVE_INTO_SELF', 'A folder can’t be moved into itself or one of its subfolders');
    }
    await this.assertNoLockedDocuments(actor.principal, row, 'moved');
    await this.relocate(row, target);
    await this.audit(actor, 'folder.moved', row, { from: row.parent_id, to: target.uuid });
    return (await this.get(actor.principal, uuid)).folder;
  }

  /** Re-parents `row` (and its subtree) under `target`. No permission checks. */
  async relocate(row: FolderRow, target: FolderRow, extra: Record<string, unknown> = {}): Promise<void> {
    const subtree = await this.db('folders')
      .where('path', 'like', `${row.path}%`)
      .select<{ path: string; depth: number }[]>('path', 'depth');
    const newPrefix = `${target.path}${row.id}/`;
    const depthDelta = target.depth + 1 - row.depth;
    for (const f of subtree) {
      if (
        f.depth + depthDelta > MAX_FOLDER_DEPTH ||
        newPrefix.length + f.path.length - row.path.length > MAX_PATH_LENGTH
      ) {
        throw badRequest('FOLDER_TOO_DEEP', 'The folder would be nested too deeply there');
      }
    }

    try {
      await this.db.transaction(async (trx) => {
        await trx('folders')
          .where({ id: row.id })
          .update({ parent_id: target.id, ...extra });
        await trx.raw(
          `UPDATE folders
              SET path = CONCAT(?, SUBSTRING(path, ?)), depth = depth + ?,
                  library_type = ?, department_id = ?
            WHERE path LIKE ?`,
          [
            newPrefix,
            row.path.length + 1,
            depthDelta,
            target.library_type,
            target.department_id,
            `${row.path}%`,
          ],
        );
        await trx.raw(
          `UPDATE documents d JOIN folders f ON f.id = d.folder_id
              SET d.department_id = ?
            WHERE f.path LIKE ?`,
          [target.department_id, `${newPrefix}%`],
        );
      });
    } catch (err) {
      if (isDuplicateKey(err, 'uq_folders_sibling_name')) throw nameConflict();
      throw err;
    }
  }

  /** Copies the folder and everything in it the actor can see. New items belong to the actor. */
  async copy(actor: Actor, uuid: string, targetUuid: string) {
    const resolver = this.resolver(actor.principal);
    const { row } = await this.folderFor(resolver, uuid, 'document.move');
    if (row.parent_id === null) throw forbidden('Library roots can’t be copied');
    const { row: target } = await this.folderFor(resolver, targetUuid, 'document.upload');
    if (target.path.startsWith(row.path)) {
      throw badRequest('COPY_INTO_SELF', 'A folder can’t be copied into itself or one of its subfolders');
    }

    // Gather the visible live subtree first so the size limit is checked before writing anything.
    const folderRows = await visibleFoldersQuery(this.db, actor.principal)
      .where('f.path', 'like', `${row.path}%`)
      .orderBy('f.depth')
      .select<FolderRow[]>(...FOLDER_COLUMNS);
    const visibleFolderIds = new Set(folderRows.map((f) => f.id));
    const docRows = (
      await visibleDocumentsQuery(this.db, actor.principal)
        .where('f.path', 'like', `${row.path}%`)
        .select<DocumentRow[]>(...DOCUMENT_COLUMNS)
    ).filter((d) => visibleFolderIds.has(d.folder_id));
    if (folderRows.length + docRows.length > MAX_COPY_ITEMS) {
      throw badRequest(
        'COPY_TOO_LARGE',
        `Folders with more than ${MAX_COPY_ITEMS} items can’t be copied in one go`,
      );
    }

    const area = await this.storageAreaFor(target);
    const newIdFor = new Map<number, FolderRow>();
    const top = await this.insertFolder(
      this.db,
      target,
      {
        name: row.name,
        description: row.description,
        ownerId: actor.principal.userId,
        createdBy: actor.principal.userId,
      },
      true,
    );
    newIdFor.set(row.id, top);
    for (const f of folderRows) {
      if (f.id === row.id || f.parent_id === null) continue;
      const parent = newIdFor.get(f.parent_id);
      if (!parent) continue; // parent not visible: skip the branch
      newIdFor.set(
        f.id,
        await this.insertFolder(
          this.db,
          parent,
          {
            name: f.name,
            description: f.description,
            ownerId: actor.principal.userId,
            createdBy: actor.principal.userId,
          },
          true,
        ),
      );
    }
    let copied = 0;
    for (const d of docRows) {
      const parent = newIdFor.get(d.folder_id);
      if (!parent) continue;
      await this.documents.copyRow(actor, d, parent, area);
      copied++;
    }
    await this.audit(actor, 'folder.copied', row, {
      to: target.uuid,
      newFolder: top.uuid,
      documents: copied,
    });
    const [dto] = await this.presenter(this.resolver(actor.principal)).folders([top]);
    return dto!;
  }

  async audit(actor: Actor, action: string, row: FolderRow, details?: Record<string, unknown>) {
    await this.ctx.audit.record({
      actorId: actor.principal.userId,
      action,
      entityType: 'folder',
      entityId: row.id,
      entityLabel: row.name,
      departmentId: row.department_id,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { uuid: row.uuid, ...details },
    });
  }

  /** Library root of a folder (for restoring into a gone parent). */
  async rootOf(folder: Pick<FolderRow, 'path'>): Promise<FolderRow> {
    const rootId = pathIds(folder.path)[0]!;
    const root = await this.db('folders as f')
      .where('f.id', rootId)
      .first<FolderRow>(...FOLDER_COLUMNS);
    if (!root) throw notFound('FOLDER_NOT_FOUND', 'Library not found');
    return root;
  }

  /** Re-exported for the recycle bin: true when the folder or an ancestor is in the bin. */
  async isGone(folderId: number): Promise<boolean> {
    const row = await this.db('folders as f')
      .where('f.id', folderId)
      .first<FolderRow | undefined>(...FOLDER_COLUMNS);
    if (!row) return true;
    const gone = await this.db('folders')
      .whereIn('id', pathIds(row.path))
      .whereNotNull('deleted_at')
      .first('id');
    return Boolean(gone);
  }

  resolverFor(p: Principal): PermissionResolver {
    return this.resolver(p);
  }
}
