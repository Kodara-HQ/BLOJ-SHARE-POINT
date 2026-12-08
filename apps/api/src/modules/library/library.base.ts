import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import type { DocumentAction } from '../rbac/policy.js';
import { isLockExempt } from '../rbac/policy.js';
import { pathIds } from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';
import { findDocument, findFolder, Presenter, type DocumentRow, type FolderRow } from './library.repo.js';
import { assertAllowed, PermissionResolver } from './permissions.js';

/** Deepest allowed folder (roots are depth 0). */
export const MAX_FOLDER_DEPTH = 30;
export const MAX_PATH_LENGTH = 1024;

export interface Actor {
  principal: Principal;
  meta: RequestMeta;
}

export const locked = () =>
  new AppError(423, 'DOCUMENT_LOCKED', 'This document is locked (for example while it is under approval)');

/** Shared helpers for the library services. */
export class LibraryBase {
  protected readonly db: Knex;

  constructor(protected readonly ctx: AppContext) {
    this.db = ctx.db;
  }

  resolver(p: Principal): PermissionResolver {
    return new PermissionResolver(this.db, p);
  }

  presenter(resolver: PermissionResolver): Presenter {
    return new Presenter(this.db, resolver);
  }

  /** Loads a live folder and checks `action`; 404 when missing, deleted or invisible. */
  async folderFor(resolver: PermissionResolver, uuid: string, action: DocumentAction) {
    const row = await findFolder(this.db, { uuid });
    if (!row) throw notFound('FOLDER_NOT_FOUND', 'Folder not found');
    const perms = await resolver.folder(row);
    if (perms.has('document.restore')) throw notFound('FOLDER_NOT_FOUND', 'Folder not found'); // in the bin
    assertAllowed(perms, action, 'FOLDER_NOT_FOUND');
    return { row, perms };
  }

  async documentFor(resolver: PermissionResolver, uuid: string, action: DocumentAction) {
    const row = await findDocument(this.db, { uuid });
    if (!row) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
    const perms = await resolver.document(row);
    if (perms.has('document.restore')) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
    assertAllowed(perms, action, 'DOCUMENT_NOT_FOUND');
    return { row, perms };
  }

  /** Physical storage area for new documents created in `folder` (docs/07 §3). */
  async storageAreaFor(folder: Pick<FolderRow, 'library_type' | 'department_id' | 'path'>): Promise<string> {
    if (folder.library_type === 'company') return 'COMPANY';
    if (folder.library_type === 'department') {
      const dept = await this.db('departments')
        .where({ id: folder.department_id })
        .first<{ code: string }>('code');
      return dept.code;
    }
    const rootId = pathIds(folder.path)[0];
    const root = await this.db('folders').where({ id: rootId }).first<{ owner_id: number }>('owner_id');
    return `PERSONAL/${root.owner_id}`;
  }

  /** Throws when a subtree holds locked documents the actor may not bypass. */
  async assertNoLockedDocuments(p: Principal, folder: FolderRow, verb: string): Promise<void> {
    if (isLockExempt(p)) return;
    const row = await this.db('documents as d')
      .join('folders as f', 'f.id', 'd.folder_id')
      .where('f.path', 'like', `${folder.path}%`)
      .whereNull('d.deleted_at')
      .where('d.is_locked', 1)
      .first<{ id: number } | undefined>('d.id');
    if (row) {
      throw new AppError(
        423,
        'FOLDER_HAS_LOCKED_DOCUMENTS',
        `This folder contains locked documents, so it can’t be ${verb}`,
      );
    }
  }

  async categoryExists(id: number): Promise<void> {
    const row = await this.db('categories').where({ id }).first('id');
    if (!row) throw badRequest('CATEGORY_NOT_FOUND', 'Unknown category');
  }

  /** Records a "recently opened" entry. */
  async touch(userId: number, documentId: number): Promise<void> {
    await this.db.raw(
      `INSERT INTO document_access (user_id, document_id, last_accessed_at, access_count)
       VALUES (?, ?, NOW(), 1)
       ON DUPLICATE KEY UPDATE last_accessed_at = NOW(), access_count = access_count + 1`,
      [userId, documentId],
    );
  }

  async recycleDays(): Promise<number> {
    return this.ctx.settings.get('recycle_bin_days');
  }

  documentRow(id: number): Promise<DocumentRow | undefined> {
    return findDocument(this.db, { id });
  }
}
