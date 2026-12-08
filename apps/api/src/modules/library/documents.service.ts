import { randomUUID } from 'node:crypto';
import { extensionOf, fileTypeFor } from '@dmcs/shared';
import type { Request } from 'express';
import type { Knex } from 'knex';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { isLockExempt } from '../rbac/policy.js';
import type { Principal } from '../rbac/principal.js';
import { matchesMagic, readHead } from './fileSniff.js';
import type { FoldersService } from './folders.service.js';
import { LibraryBase, locked, type Actor } from './library.base.js';
import {
  DOCUMENT_COLUMNS,
  findDocument,
  isDuplicateKey,
  type DocumentDto,
  type DocumentRow,
  type FolderRow,
  type UserRef,
} from './library.repo.js';
import { firstFreeName, nameProblem, sanitizeFilename } from './names.js';
import { ScannerUnavailableError } from './scanner.js';
import { FileTooLargeError, type ReceivedFile } from './storage.service.js';
import { parseMultipart, type IncomingFile } from './upload.js';

export type ConflictMode = 'rename' | 'version' | 'fail';

export interface UploadResult {
  name: string;
  status: 'uploaded' | 'versioned' | 'rejected';
  code?: string;
  message?: string;
  document?: DocumentDto;
}

interface CheckedFile extends ReceivedFile {
  name: string;
  extension: string;
  mimeType: string;
  scanStatus: 'clean' | 'skipped';
}

interface Rejection {
  code: string;
  message: string;
  /** HTTP status when a single-file operation fails with this rejection. */
  status: number;
}

export interface VersionDto {
  id: number;
  versionNumber: number;
  sizeBytes: number;
  sha256: string;
  source: 'upload' | 'onlyoffice' | 'restore' | 'copy';
  restoredFromVersion: number | null;
  changeDescription: string | null;
  originalFilename: string;
  modifiedBy: UserRef | null;
  contributors: UserRef[];
  createdAt: string;
  isCurrent: boolean;
  /** An approval run on exactly this version finished as approved (docs/04 §3.8). */
  approved: boolean;
}

const nameConflict = () => conflict('NAME_CONFLICT', 'An item with this name already exists in that folder');

const formatBytes = (n: number) =>
  n >= 1024 ** 3
    ? `${(n / 1024 ** 3).toFixed(1)} GB`
    : n >= 1024 ** 2
      ? `${Math.round(n / 1024 ** 2)} MB`
      : `${Math.round(n / 1024)} KB`;

export const TAG_PATTERN = /^[^,<>]{1,50}$/;

export class DocumentsService extends LibraryBase {
  folders!: FoldersService;

  // -------------------------------------------------------------------------
  // Upload pipeline (docs/04 §3.4): allow-list → size → magic bytes → ClamAV → commit
  // -------------------------------------------------------------------------

  /** Runs the upload checks on one incoming file; on success the file sits in Temporary/. */
  async checkFile(
    actor: Actor,
    file: IncomingFile,
    maxBytes: number,
  ): Promise<CheckedFile | (Rejection & { name: string })> {
    const name = sanitizeFilename(file.filename);
    const reject = (code: string, message: string, status = 422) => ({
      name: name || file.filename,
      code,
      message,
      status,
    });
    if (!name) {
      file.stream.resume();
      return reject('INVALID_NAME', 'The file has no name', 400);
    }
    const extension = extensionOf(name);
    const type = extension ? fileTypeFor(extension) : undefined;
    if (!type) {
      file.stream.resume();
      return reject(
        'FILE_TYPE_NOT_ALLOWED',
        extension ? `.${extension} files can’t be uploaded` : 'Files without an extension can’t be uploaded',
        415,
      );
    }
    let received: ReceivedFile;
    try {
      received = await this.ctx.storage.receive(file.stream, maxBytes);
    } catch (err) {
      if (err instanceof FileTooLargeError) {
        return reject('FILE_TOO_LARGE', `Files can be at most ${formatBytes(maxBytes)}`, 413);
      }
      throw err;
    }
    const fail = async (code: string, message: string, status?: number) => {
      await this.ctx.storage.discard(received.tempPath);
      return reject(code, message, status);
    };
    if (received.sizeBytes === 0) return fail('FILE_EMPTY', 'The file is empty');
    if (!matchesMagic(extension, await readHead(received.tempPath))) {
      return fail('FILE_CONTENT_MISMATCH', `The file’s contents don’t match its .${extension} extension`);
    }
    try {
      const verdict = await this.ctx.scanner.scanFile(received.tempPath);
      if (!verdict.clean) {
        await this.ctx.audit.record({
          actorId: actor.principal.userId,
          action: 'upload.malware_detected',
          entityType: 'upload',
          entityLabel: name,
          ip: actor.meta.ip,
          userAgent: actor.meta.userAgent,
          details: { signature: verdict.signature, sha256: received.sha256, sizeBytes: received.sizeBytes },
        });
        return fail('MALWARE_DETECTED', 'This file was blocked because it contains malware');
      }
    } catch (err) {
      if (err instanceof ScannerUnavailableError) {
        this.ctx.logger.error({ err }, 'Upload rejected: malware scanner unavailable');
        return fail(
          'SCANNER_UNAVAILABLE',
          'Uploads are paused because the malware scanner is unavailable. Try again later.',
          503,
        );
      }
      await this.ctx.storage.discard(received.tempPath);
      throw err;
    }
    return { ...received, name, extension, mimeType: type.mimeTypes[0]!, scanStatus: this.ctx.scanner.mode };
  }

  async assertQuota(folder: Pick<FolderRow, 'library_type' | 'department_id'>, addBytes: number) {
    if (folder.library_type !== 'department' || folder.department_id === null) return;
    const dept = await this.db('departments')
      .where({ id: folder.department_id })
      .first<{ storage_quota_bytes: number | null }>('storage_quota_bytes');
    if (!dept?.storage_quota_bytes) return;
    const used = await this.db('document_versions as v')
      .join('documents as d', 'd.id', 'v.document_id')
      .where('d.department_id', folder.department_id)
      .sum<{ total: string | null }[]>({ total: 'v.size_bytes' });
    if (Number(used[0]?.total ?? 0) + addBytes > Number(dept.storage_quota_bytes)) {
      throw new AppError(507, 'QUOTA_EXCEEDED', 'The department’s storage quota is full');
    }
  }

  async upload(actor: Actor, req: Request, folderUuid: string, mode: ConflictMode) {
    const resolver = this.resolver(actor.principal);
    const { row: folder } = await this.folderFor(resolver, folderUuid, 'document.upload');
    const maxBytes = await this.ctx.settings.get('max_upload_bytes');
    const area = await this.storageAreaFor(folder);
    const results: UploadResult[] = [];

    const { truncated } = await parseMultipart(req, async (file) => {
      const checked = await this.checkFile(actor, file, maxBytes);
      if ('code' in checked) {
        results.push({
          name: checked.name,
          status: 'rejected',
          code: checked.code,
          message: checked.message,
        });
        return;
      }
      try {
        results.push(await this.store(actor, folder, area, checked, mode));
      } catch (err) {
        await this.ctx.storage.discard(checked.tempPath);
        if (!(err instanceof AppError) || err.status >= 500) throw err;
        results.push({ name: checked.name, status: 'rejected', code: err.code, message: err.message });
      }
    });
    if (truncated) {
      results.push({
        name: '',
        status: 'rejected',
        code: 'TOO_MANY_FILES',
        message: 'Some files were skipped: upload at most 20 files at a time',
      });
    }
    return { results };
  }

  private async store(
    actor: Actor,
    folder: FolderRow,
    area: string,
    file: CheckedFile,
    mode: ConflictMode,
  ): Promise<UploadResult> {
    await this.assertQuota(folder, file.sizeBytes);
    if (mode === 'version') {
      const existing = await this.db('documents as d')
        .where({ 'd.folder_id': folder.id, 'd.name': file.name })
        .whereNull('d.deleted_at')
        .first<DocumentRow | undefined>(...DOCUMENT_COLUMNS);
      if (existing) {
        const perms = await this.resolver(actor.principal).document(existing);
        if (existing.extension !== file.extension || !perms.has('document.edit')) throw nameConflict();
        await this.addVersion(actor, existing, file, { source: 'upload' });
        return {
          name: file.name,
          status: 'versioned',
          document: await this.dto(actor.principal, existing.id),
        };
      }
    }
    const row = await this.insertDocument(actor, folder, area, file, {
      source: 'upload',
      autoRename: mode === 'rename',
    });
    await this.audit(actor, 'document.uploaded', row, { sizeBytes: file.sizeBytes, sha256: file.sha256 });
    await this.ctx.activity.documentAdded(actor.principal.userId, row);
    return { name: file.name, status: 'uploaded', document: await this.dto(actor.principal, row.id) };
  }

  /** Writes a new document (version 1) from a checked temp file. */
  async insertDocument(
    actor: Actor,
    folder: FolderRow,
    area: string,
    file: CheckedFile,
    opts: {
      source: 'upload' | 'copy';
      autoRename: boolean;
      description?: string | null;
      categoryId?: number | null;
      tagIds?: number[];
    },
  ): Promise<DocumentRow> {
    const uuid = randomUUID();
    const relative = await this.ctx.storage.commitVersionBlob(file.tempPath, {
      area,
      documentUuid: uuid,
      versionNumber: 1,
      extension: file.extension,
    });
    const me = actor.principal.userId;
    let name = file.name;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.db.transaction(async (trx) => {
            const now = new Date();
            const [id] = await trx('documents').insert({
              uuid,
              folder_id: folder.id,
              department_id: folder.department_id,
              storage_area: area,
              owner_id: me,
              name,
              extension: file.extension,
              mime_type: file.mimeType,
              size_bytes: file.sizeBytes,
              version_count: 1,
              description: opts.description ?? null,
              category_id: opts.categoryId ?? null,
              last_modified_by: me,
              last_modified_at: now,
              created_by: me,
            });
            const [versionId] = await trx('document_versions').insert({
              document_id: id,
              version_number: 1,
              storage_path: relative,
              original_filename: name,
              size_bytes: file.sizeBytes,
              sha256: file.sha256,
              mime_type: file.mimeType,
              source: opts.source,
              scan_status: file.scanStatus,
              modified_by: me,
            });
            await trx('documents').where({ id }).update({ current_version_id: versionId });
            if (opts.tagIds?.length) {
              await trx('document_tags').insert(opts.tagIds.map((tag_id) => ({ document_id: id, tag_id })));
            }
            return (await findDocument(trx, { id: id! }))!;
          });
        } catch (err) {
          if (!isDuplicateKey(err, 'uq_documents_folder_name')) throw err;
          if (!opts.autoRename || attempt >= 20) throw nameConflict();
          const taken = (await this.db('documents')
            .where({ folder_id: folder.id })
            .whereNull('deleted_at')
            .pluck('name')) as string[];
          name = firstFreeName(file.name, taken, 1);
        }
      }
    } catch (err) {
      await this.ctx.storage.deleteBlob(relative);
      throw err;
    }
  }

  /** Appends a version (write-once blob, then one transaction for the row and the pointer). */
  async addVersion(
    actor: Actor,
    doc: DocumentRow,
    file: ReceivedFile & { scanStatus?: 'clean' | 'skipped'; name?: string },
    opts: {
      source: 'upload' | 'restore' | 'onlyoffice';
      changeDescription?: string | null;
      restoredFromVersionId?: number;
      /** Everyone who edited this version (ONLYOFFICE co-editing); the actor is always included. */
      contributors?: readonly number[];
      /** Force-save (status 6): the editing session continues, so its key must not change. */
      keepEditKey?: boolean;
    },
  ): Promise<number> {
    const me = actor.principal.userId;
    let committed: string | undefined;
    try {
      const versionNumber = await this.db.transaction(async (trx) => {
        const current = await trx('documents')
          .where({ id: doc.id })
          .forUpdate()
          .first<{ version_count: number; status: DocumentRow['status']; deleted_at: Date | null }>(
            'version_count',
            'status',
            'deleted_at',
          );
        if (!current || current.deleted_at) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
        const n = current.version_count + 1;
        committed = await this.ctx.storage.commitVersionBlob(file.tempPath, {
          area: doc.storage_area,
          documentUuid: doc.uuid,
          versionNumber: n,
          extension: doc.extension,
        });
        const [versionId] = await trx('document_versions').insert({
          document_id: doc.id,
          version_number: n,
          storage_path: committed,
          original_filename: file.name ?? doc.name,
          size_bytes: file.sizeBytes,
          sha256: file.sha256,
          mime_type: doc.mime_type,
          source: opts.source,
          restored_from_version_id: opts.restoredFromVersionId ?? null,
          change_description: opts.changeDescription ?? null,
          scan_status: file.scanStatus ?? 'clean',
          modified_by: me,
        });
        if (opts.contributors) {
          const ids = [...new Set([me, ...opts.contributors])];
          await trx('document_version_contributors').insert(
            ids.map((user_id) => ({ version_id: versionId, user_id })),
          );
        }
        await trx('documents')
          .where({ id: doc.id })
          .update({
            current_version_id: versionId,
            version_count: n,
            size_bytes: file.sizeBytes,
            last_modified_by: me,
            last_modified_at: new Date(),
            // Reviewed and kept: a retention flag is raised again only once the new version ages out.
            retention_flagged_at: null,
            // A new key starts a new co-editing session on the new version (docs/01 §4 rule 1).
            ...(opts.keepEditKey ? {} : { edit_key: null }),
            // A changed document is no longer the approved version (docs/04 §3.8).
            ...(current.status === 'approved' ? { status: 'draft' } : {}),
          });
        return n;
      });
      await this.audit(
        actor,
        opts.source === 'restore'
          ? 'document.version_restored'
          : opts.source === 'onlyoffice'
            ? 'document.edited_online'
            : 'document.version_uploaded',
        doc,
        {
          versionNumber,
          ...(opts.restoredFromVersionId ? { restoredFromVersionId: opts.restoredFromVersionId } : {}),
        },
      );
      this.ctx.realtime.toDocument(doc.uuid, 'document:updated', { uuid: doc.uuid, versionNumber });
      await this.ctx.activity.documentUpdated(actor.principal.userId, doc, versionNumber, opts.source);
      return versionNumber;
    } catch (err) {
      if (committed) await this.ctx.storage.deleteBlob(committed);
      await this.ctx.storage.discard(file.tempPath).catch(() => undefined);
      throw err;
    }
  }

  async uploadVersion(actor: Actor, req: Request, uuid: string, changeDescription: string | null) {
    const resolver = this.resolver(actor.principal);
    const { row: doc, perms } = await this.documentFor(resolver, uuid, 'document.view');
    if (doc.is_locked && !isLockExempt(actor.principal)) throw locked();
    if (!perms.has('document.edit')) throw forbidden();
    const folder = (await this.db('folders as f')
      .where('f.id', doc.folder_id)
      .first<FolderRow>('f.library_type', 'f.department_id'))!;
    const maxBytes = await this.ctx.settings.get('max_upload_bytes');
    let outcome: { version: number } | Rejection | undefined;
    await parseMultipart(
      req,
      async (file) => {
        const checked = await this.checkFile(actor, file, maxBytes);
        if ('code' in checked) {
          outcome = checked;
          return;
        }
        if (checked.extension !== doc.extension) {
          await this.ctx.storage.discard(checked.tempPath);
          outcome = {
            code: 'VERSION_TYPE_MISMATCH',
            message: `A new version must also be a .${doc.extension} file`,
            status: 422,
          };
          return;
        }
        try {
          await this.assertQuota(folder, checked.sizeBytes);
        } catch (err) {
          await this.ctx.storage.discard(checked.tempPath);
          throw err;
        }
        outcome = {
          version: await this.addVersion(actor, doc, checked, { source: 'upload', changeDescription }),
        };
      },
      1,
    );
    if (!outcome) throw badRequest('FILE_REQUIRED', 'Choose a file to upload');
    if ('code' in outcome) throw new AppError(outcome.status, outcome.code, outcome.message);
    return this.dto(actor.principal, doc.id);
  }

  // -------------------------------------------------------------------------
  // Metadata and organisation
  // -------------------------------------------------------------------------

  async dto(p: Principal, id: number): Promise<DocumentDto> {
    const row = (await findDocument(this.db, { id }))!;
    const [dto] = await this.presenter(this.resolver(p)).documents([row]);
    if (!dto) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
    return dto;
  }

  async get(actor: Actor, uuid: string): Promise<DocumentDto> {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.documentFor(resolver, uuid, 'document.view');
    await this.touch(actor.principal.userId, row.id);
    const [dto] = await this.presenter(resolver).documents([row], new Map([[row.id, perms]]));
    return dto!;
  }

  async tagIds(trx: Knex, names: string[], userId: number): Promise<number[]> {
    const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    for (const n of clean)
      if (!TAG_PATTERN.test(n))
        throw badRequest('INVALID_TAG', 'Tags are 1–50 characters, without commas or < >');
    if (!clean.length) return [];
    await trx('tags')
      .insert(clean.map((name) => ({ name, created_by: userId })))
      .onConflict()
      .ignore();
    return (await trx('tags').whereIn('name', clean).pluck('id')) as number[];
  }

  async update(
    actor: Actor,
    uuid: string,
    input: { name?: string; description?: string | null; categoryId?: number | null; tags?: string[] },
  ): Promise<DocumentDto> {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.documentFor(resolver, uuid, 'document.view');
    const changes: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== row.name) {
      if (!perms.has('document.rename')) throw row.is_locked ? locked() : forbidden();
      const problem = nameProblem(input.name);
      if (problem) throw badRequest('INVALID_NAME', problem);
      if (extensionOf(input.name) !== row.extension) {
        throw badRequest('EXTENSION_CHANGE', `Keep the .${row.extension} extension when renaming`);
      }
      changes.name = input.name;
    }
    const metadata =
      input.description !== undefined || input.categoryId !== undefined || input.tags !== undefined;
    if (metadata && !perms.has('document.edit')) throw row.is_locked ? locked() : forbidden();
    if (input.description !== undefined) changes.description = input.description;
    if (input.categoryId !== undefined) {
      if (input.categoryId !== null) await this.categoryExists(input.categoryId);
      changes.category_id = input.categoryId;
    }
    try {
      await this.db.transaction(async (trx) => {
        if (Object.keys(changes).length) await trx('documents').where({ id: row.id }).update(changes);
        if (input.tags !== undefined) {
          const ids = await this.tagIds(trx, input.tags, actor.principal.userId);
          await trx('document_tags').where({ document_id: row.id }).delete();
          if (ids.length)
            await trx('document_tags').insert(ids.map((tag_id) => ({ document_id: row.id, tag_id })));
        }
      });
    } catch (err) {
      if (isDuplicateKey(err, 'uq_documents_folder_name')) throw nameConflict();
      throw err;
    }
    const changed = [...Object.keys(changes), ...(input.tags !== undefined ? ['tags'] : [])];
    if (changed.length) {
      await this.audit(actor, changes.name ? 'document.renamed' : 'document.updated', row, {
        changes: changed,
        ...(changes.name ? { from: row.name, to: changes.name } : {}),
      });
    }
    return this.dto(actor.principal, row.id);
  }

  async move(actor: Actor, uuid: string, targetUuid: string): Promise<DocumentDto> {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.documentFor(resolver, uuid, 'document.view');
    if (!perms.has('document.move')) throw row.is_locked ? locked() : forbidden();
    const { row: target } = await this.folderFor(resolver, targetUuid, 'document.upload');
    if (target.id === row.folder_id) return this.dto(actor.principal, row.id);
    try {
      await this.db('documents')
        .where({ id: row.id })
        .update({ folder_id: target.id, department_id: target.department_id });
    } catch (err) {
      if (isDuplicateKey(err, 'uq_documents_folder_name')) throw nameConflict();
      throw err;
    }
    await this.audit(actor, 'document.moved', row, { to: target.uuid });
    return this.dto(actor.principal, row.id);
  }

  /** Copies the current version of `row` into `target` as a new document owned by the actor. */
  async copyRow(actor: Actor, row: DocumentRow, target: FolderRow, area: string): Promise<DocumentRow> {
    const version = await this.db('document_versions')
      .where({ id: row.current_version_id })
      .first<{ storage_path: string; scan_status: 'clean' | 'skipped' }>('storage_path', 'scan_status');
    if (!version) throw notFound('VERSION_NOT_FOUND', 'The document has no content to copy');
    await this.assertQuota(target, Number(row.size_bytes));
    const temp = await this.ctx.storage.copyToTemp(version.storage_path);
    const tagIds = (await this.db('document_tags')
      .where({ document_id: row.id })
      .pluck('tag_id')) as number[];
    try {
      return await this.insertDocument(
        actor,
        target,
        area,
        {
          ...temp,
          name: row.name,
          extension: row.extension,
          mimeType: row.mime_type,
          scanStatus: version.scan_status,
        },
        {
          source: 'copy',
          autoRename: true,
          description: row.description,
          categoryId: row.category_id,
          tagIds,
        },
      );
    } finally {
      await this.ctx.storage.discard(temp.tempPath);
    }
  }

  async copy(actor: Actor, uuid: string, targetUuid: string): Promise<DocumentDto> {
    const resolver = this.resolver(actor.principal);
    const { row } = await this.documentFor(resolver, uuid, 'document.move');
    const { row: target } = await this.folderFor(resolver, targetUuid, 'document.upload');
    const created = await this.copyRow(actor, row, target, await this.storageAreaFor(target));
    await this.audit(actor, 'document.copied', row, { to: target.uuid, newDocument: created.uuid });
    return this.dto(actor.principal, created.id);
  }

  async remove(actor: Actor, uuid: string): Promise<void> {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.documentFor(resolver, uuid, 'document.view');
    if (!perms.has('document.delete')) throw row.is_locked ? locked() : forbidden();
    const days = await this.recycleDays();
    const now = new Date();
    await this.db('documents')
      .where({ id: row.id })
      .update({
        deleted_at: now,
        deleted_by: actor.principal.userId,
        purge_after: new Date(now.getTime() + days * 86_400_000),
      });
    // Followers are told before their favourite is cleared.
    await this.ctx.activity.itemDeleted(
      actor.principal.userId,
      { kind: 'document', ...row },
      row.owner_id,
      row.folder_id,
    );
    await this.db('favourites').where({ document_id: row.id }).delete();
    await this.audit(actor, 'document.deleted', row);
  }

  // -------------------------------------------------------------------------
  // Versions and content
  // -------------------------------------------------------------------------

  async versions(p: Principal, uuid: string): Promise<VersionDto[]> {
    const { row } = await this.documentFor(this.resolver(p), uuid, 'document.view');
    const rows = await this.db('document_versions as v')
      .leftJoin('users as u', 'u.id', 'v.modified_by')
      .leftJoin('document_versions as r', 'r.id', 'v.restored_from_version_id')
      .where('v.document_id', row.id)
      .orderBy('v.version_number', 'desc')
      .select<
        {
          id: number;
          version_number: number;
          size_bytes: number;
          sha256: string;
          source: VersionDto['source'];
          change_description: string | null;
          original_filename: string;
          created_at: Date;
          restored_number: number | null;
          u_uuid: string | null;
          first_name: string | null;
          last_name: string | null;
        }[]
      >(
        'v.id',
        'v.version_number',
        'v.size_bytes',
        'v.sha256',
        'v.source',
        'v.change_description',
        'v.original_filename',
        'v.created_at',
        'r.version_number as restored_number',
        'u.uuid as u_uuid',
        'u.first_name',
        'u.last_name',
      );
    const contributors = await this.db('document_version_contributors as c')
      .join('users as u', 'u.id', 'c.user_id')
      .whereIn(
        'c.version_id',
        rows.map((r) => r.id),
      )
      .select<{ version_id: number; uuid: string; first_name: string; last_name: string }[]>(
        'c.version_id',
        'u.uuid',
        'u.first_name',
        'u.last_name',
      );
    const approved = new Set(
      (
        await this.db('approvals')
          .where({ document_id: row.id, status: 'approved' })
          .distinct<{ version_id: number }[]>('version_id')
      ).map((a) => a.version_id),
    );
    return rows.map((r) => ({
      id: r.id,
      versionNumber: r.version_number,
      sizeBytes: Number(r.size_bytes),
      sha256: r.sha256,
      source: r.source,
      restoredFromVersion: r.restored_number,
      changeDescription: r.change_description,
      originalFilename: r.original_filename,
      modifiedBy: r.u_uuid ? { uuid: r.u_uuid, displayName: `${r.first_name} ${r.last_name}` } : null,
      contributors: contributors
        .filter((c) => c.version_id === r.id)
        .map((c) => ({ uuid: c.uuid, displayName: `${c.first_name} ${c.last_name}` })),
      createdAt: new Date(r.created_at).toISOString(),
      isCurrent: r.id === row.current_version_id,
      approved: approved.has(r.id),
    }));
  }

  private async versionOf(doc: DocumentRow, versionId?: number) {
    const id = versionId ?? doc.current_version_id;
    const v = await this.db('document_versions')
      .where({ id, document_id: doc.id })
      .first<
        | { id: number; version_number: number; storage_path: string; size_bytes: number; mime_type: string }
        | undefined
      >('id', 'version_number', 'storage_path', 'size_bytes', 'mime_type');
    if (!v) throw notFound('VERSION_NOT_FOUND', 'Version not found');
    return v;
  }

  async restoreVersion(actor: Actor, uuid: string, versionId: number, changeDescription: string | null) {
    const resolver = this.resolver(actor.principal);
    const { row, perms } = await this.documentFor(resolver, uuid, 'document.view');
    if (row.is_locked && !isLockExempt(actor.principal)) throw locked();
    if (!perms.has('document.restore_version')) throw forbidden();
    const version = await this.versionOf(row, versionId);
    if (version.id === row.current_version_id) {
      throw badRequest('ALREADY_CURRENT', 'That version is already the current one');
    }
    const temp = await this.ctx.storage.copyToTemp(version.storage_path);
    await this.addVersion(actor, row, temp, {
      source: 'restore',
      restoredFromVersionId: version.id,
      changeDescription: changeDescription ?? `Restored from version ${version.version_number}`,
    });
    return this.dto(actor.principal, row.id);
  }

  async updateVersionNote(actor: Actor, uuid: string, versionId: number, changeDescription: string | null) {
    const { row } = await this.documentFor(this.resolver(actor.principal), uuid, 'document.edit');
    const version = await this.versionOf(row, versionId);
    await this.db('document_versions')
      .where({ id: version.id })
      .update({ change_description: changeDescription });
    return (await this.versions(actor.principal, uuid)).find((v) => v.id === version.id)!;
  }

  /**
   * Opens a version for streaming. `inline` (preview) needs view and is limited to types a browser
   * shows safely in a sandbox; attachments need download.
   */
  async open(actor: Actor, uuid: string, opts: { versionId?: number; inline: boolean }) {
    const resolver = this.resolver(actor.principal);
    const { row } = await this.documentFor(
      resolver,
      uuid,
      opts.inline ? 'document.view' : 'document.download',
    );
    if (opts.inline && !['pdf', 'image', 'text'].includes(fileTypeFor(row.extension)?.kind ?? '')) {
      throw badRequest('PREVIEW_UNAVAILABLE', 'This file type can’t be previewed in the browser');
    }
    const version = await this.versionOf(row, opts.versionId);
    if (!(await this.ctx.storage.exists(version.storage_path))) {
      this.ctx.logger.error(
        { documentId: row.id, versionId: version.id },
        'Version blob is missing from storage',
      );
      throw new AppError(
        500,
        'BLOB_MISSING',
        'The file is missing from storage. An administrator has been notified.',
      );
    }
    await this.touch(actor.principal.userId, row.id);
    if (!opts.inline) {
      await this.audit(actor, 'document.downloaded', row, { versionNumber: version.version_number });
    }
    const name =
      version.id === row.current_version_id
        ? row.name
        : row.name.replace(
            new RegExp(`\\.${row.extension}$`),
            ` (v${version.version_number}).${row.extension}`,
          );
    return {
      name,
      mimeType: version.mime_type,
      sizeBytes: Number(version.size_bytes),
      stream: () => this.ctx.storage.openRead(version.storage_path),
      extension: row.extension,
    };
  }

  async audit(actor: Actor, action: string, row: DocumentRow, details?: Record<string, unknown>) {
    await this.ctx.audit.record({
      actorId: actor.principal.userId,
      action,
      entityType: 'document',
      entityId: row.id,
      entityLabel: row.name,
      departmentId: row.department_id,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { uuid: row.uuid, ...details },
    });
  }
}
