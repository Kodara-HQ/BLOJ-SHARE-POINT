import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fileTypeFor } from '@dmcs/shared';
import type { AppContext } from '../../context.js';
import { AppError, badRequest, conflict, forbidden } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { isLockExempt } from '../rbac/policy.js';
import { loadPrincipal, type Principal } from '../rbac/principal.js';
import type { DocumentsService } from '../library/documents.service.js';
import { LibraryBase, type Actor } from '../library/library.base.js';
import { findDocument, isDuplicateKey, type DocumentDto, type DocumentRow } from '../library/library.repo.js';
import { sanitizeFilename } from '../library/names.js';
import { blankFile, type BlankType } from './blankFiles.js';
import { DsJwt } from './dsJwt.js';

/** Callback statuses (docs/01 §4 rule 2). */
export const CB = { editing: 1, save: 2, saveError: 3, closed: 4, forceSave: 6, forceSaveError: 7 } as const;

export interface CallbackPayload {
  key?: unknown;
  status?: unknown;
  url?: unknown;
  changesurl?: unknown;
  users?: unknown;
  actions?: unknown;
  history?: unknown;
  forcesavetype?: unknown;
}

export type ReadOnlyReason = 'no_permission' | 'locked' | 'format' | null;

export interface EditorConfigResponse {
  documentServerUrl: string;
  mode: 'edit' | 'view';
  readOnlyReason: ReadOnlyReason;
  config: Record<string, unknown> & { token: string };
  token: string;
}

export interface CollaboratorDto {
  uuid: string;
  displayName: string;
  connectedAt: string;
  lastSeenAt: string;
}

/** A processing claim older than this is assumed to have crashed and may be retried. */
const STALE_CLAIM_MS = 10 * 60_000;
/** Presence rows not refreshed for this long are ignored (a missed "disconnected" callback). */
const PRESENCE_TTL_MS = 12 * 3600_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

class CallbackFailure extends Error {}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * ONLYOFFICE Docs integration (docs/01 §4): editor configs, the save callback, presence and
 * force-save. The Document Server is trusted only through the shared JWT secret, and edited files
 * are only downloaded from ONLYOFFICE_INTERNAL_URL.
 */
export class OnlyofficeService extends LibraryBase {
  readonly jwt: DsJwt | null;

  constructor(
    ctx: AppContext,
    readonly documents: DocumentsService,
  ) {
    super(ctx);
    const { ONLYOFFICE_ENABLED, ONLYOFFICE_JWT_SECRET, ONLYOFFICE_JWT_HEADER } = ctx.env;
    this.jwt =
      ONLYOFFICE_ENABLED && ONLYOFFICE_JWT_SECRET
        ? new DsJwt(ONLYOFFICE_JWT_SECRET, ONLYOFFICE_JWT_HEADER)
        : null;
  }

  private requireJwt(): DsJwt {
    if (!this.jwt) {
      throw new AppError(503, 'EDITOR_UNAVAILABLE', 'Online editing isn’t available on this server yet');
    }
    return this.jwt;
  }

  private get internalBase() {
    return this.ctx.env.API_INTERNAL_URL_FOR_ONLYOFFICE.replace(/\/+$/, '');
  }

  // -------------------------------------------------------------------------
  // Document key (docs/01 §4 rule 1)
  // -------------------------------------------------------------------------

  /** The key everyone opening this version shares; created on first open, cleared by a save. */
  async ensureKey(doc: Pick<DocumentRow, 'id'>): Promise<string> {
    const row = await this.db('documents')
      .where({ id: doc.id })
      .first<{ edit_key: string | null; current_version_id: number }>('edit_key', 'current_version_id');
    if (row.edit_key) return row.edit_key;
    const salt = randomBytes(16).toString('hex');
    const key = createHash('sha256')
      .update(`${doc.id}:${row.current_version_id}:${salt}`)
      .digest('hex')
      .slice(0, 20);
    // Only the first opener sets it; everyone else reads the winner's key.
    await this.db('documents').where({ id: doc.id }).whereNull('edit_key').update({ edit_key: key });
    const after = await this.db('documents').where({ id: doc.id }).first<{ edit_key: string }>('edit_key');
    return after.edit_key;
  }

  // -------------------------------------------------------------------------
  // Browser-facing
  // -------------------------------------------------------------------------

  async editorConfig(actor: Actor, uuid: string, requested: 'edit' | 'view'): Promise<EditorConfigResponse> {
    const jwt = this.requireJwt();
    const { row: doc, perms } = await this.documentFor(this.resolver(actor.principal), uuid, 'document.view');
    const type = fileTypeFor(doc.extension);
    if (!type?.editorType) {
      throw new AppError(
        415,
        'NOT_SUPPORTED_IN_EDITOR',
        `.${doc.extension} files can’t be opened in the editor`,
      );
    }
    const lockedForMe = Boolean(doc.is_locked) && !isLockExempt(actor.principal);
    // The policy already withholds edit on locked documents, so "locked" is checked first.
    const readOnlyReason: ReadOnlyReason = !type.editable
      ? 'format'
      : lockedForMe
        ? 'locked'
        : !perms.has('document.edit')
          ? 'no_permission'
          : null;
    const mode = requested === 'edit' && readOnlyReason === null ? 'edit' : 'view';
    const canDownload = perms.has('document.download');
    const key = await this.ensureKey(doc);
    const user = await this.db('users')
      .where({ id: actor.principal.userId })
      .first<{ uuid: string; first_name: string; last_name: string }>('uuid', 'first_name', 'last_name');

    const config: Record<string, unknown> = {
      documentType: type.editorType,
      document: {
        fileType: doc.extension,
        key,
        title: doc.name,
        url: `${this.internalBase}/internal/onlyoffice/files/${doc.current_version_id}`,
        permissions: {
          edit: mode === 'edit',
          comment: mode === 'edit',
          review: mode === 'edit',
          fillForms: mode === 'edit',
          // Download, print and copy mirror the download permission (docs/01 §4 rule 7).
          download: canDownload,
          print: canDownload,
          copy: canDownload,
        },
      },
      editorConfig: {
        mode,
        lang: 'en',
        user: { id: user.uuid, name: `${user.first_name} ${user.last_name}` },
        customization: { forcesave: true, autosave: true, goback: false, chat: false },
        ...(mode === 'edit'
          ? { callbackUrl: `${this.internalBase}/internal/onlyoffice/callback/${doc.uuid}` }
          : {}),
      },
    };
    const token = await jwt.sign(config);
    await this.touch(actor.principal.userId, doc.id);
    await this.documents.audit(actor, 'document.editor_opened', doc, { mode });
    return {
      documentServerUrl: this.ctx.env.ONLYOFFICE_PUBLIC_PATH,
      mode,
      readOnlyReason,
      config: { ...config, token },
      token,
    };
  }

  async collaborators(p: Principal, uuid: string): Promise<CollaboratorDto[]> {
    const { row: doc } = await this.documentFor(this.resolver(p), uuid, 'document.view');
    const key = await this.db('documents')
      .where({ id: doc.id })
      .first<{ edit_key: string | null }>('edit_key');
    if (!key.edit_key) return [];
    const rows = await this.db('document_collaborators as c')
      .join('users as u', 'u.id', 'c.user_id')
      .where({ 'c.document_id': doc.id, 'c.edit_key': key.edit_key })
      .whereNull('c.disconnected_at')
      .where('c.last_seen_at', '>', new Date(Date.now() - PRESENCE_TTL_MS))
      .orderBy('c.connected_at')
      .select<
        { uuid: string; first_name: string; last_name: string; connected_at: Date; last_seen_at: Date }[]
      >('u.uuid', 'u.first_name', 'u.last_name', 'c.connected_at', 'c.last_seen_at');
    return rows.map((r) => ({
      uuid: r.uuid,
      displayName: `${r.first_name} ${r.last_name}`,
      connectedAt: r.connected_at.toISOString(),
      lastSeenAt: r.last_seen_at.toISOString(),
    }));
  }

  /** Asks the Document Server to save the open session now (Command Service "forcesave"). */
  async forceSave(actor: Actor, uuid: string): Promise<{ saved: boolean }> {
    const jwt = this.requireJwt();
    const { row: doc, perms } = await this.documentFor(this.resolver(actor.principal), uuid, 'document.view');
    if (!perms.has('document.edit')) throw forbidden();
    const { edit_key: key } = await this.db('documents')
      .where({ id: doc.id })
      .first<{ edit_key: string | null }>('edit_key');
    if (!key) throw conflict('NO_EDITING_SESSION', 'Nobody is editing this document right now');
    const body = { c: 'forcesave', key };
    let result: { error?: number };
    try {
      const res = await fetch(
        `${this.ctx.env.ONLYOFFICE_INTERNAL_URL.replace(/\/+$/, '')}/coauthoring/CommandService.ashx`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, token: await jwt.sign(body, 300) }),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        },
      );
      result = (await res.json()) as { error?: number };
    } catch (err) {
      this.ctx.logger.error({ err }, 'ONLYOFFICE command service unreachable');
      throw new AppError(503, 'EDITOR_UNAVAILABLE', 'The document server didn’t respond. Try again.');
    }
    // Command Service errors: 0 ok, 1 key not found, 4 no changes to save.
    if (result.error === 0) return { saved: true };
    if (result.error === 4) return { saved: false };
    if (result.error === 1) throw conflict('NO_EDITING_SESSION', 'Nobody is editing this document right now');
    this.ctx.logger.error({ error: result.error }, 'ONLYOFFICE forcesave failed');
    throw new AppError(502, 'FORCE_SAVE_FAILED', 'The document server couldn’t save the document');
  }

  /** "New document / spreadsheet / presentation" in a folder. */
  async createBlank(
    actor: Actor,
    input: { folderUuid: string; name: string; type: BlankType },
  ): Promise<DocumentDto> {
    const { row: folder } = await this.folderFor(
      this.resolver(actor.principal),
      input.folderUuid,
      'document.upload',
    );
    let name = sanitizeFilename(input.name);
    if (!name) throw badRequest('INVALID_NAME', 'Enter a name');
    if (!name.toLowerCase().endsWith(`.${input.type}`)) name = `${name}.${input.type}`;
    const checked = await this.documents.checkFile(
      actor,
      { filename: name, stream: Readable.from([blankFile(input.type)]) },
      Number.MAX_SAFE_INTEGER,
    );
    if ('code' in checked) throw new AppError(checked.status, checked.code, checked.message);
    try {
      await this.documents.assertQuota(folder, checked.sizeBytes);
    } catch (err) {
      await this.ctx.storage.discard(checked.tempPath);
      throw err;
    }
    const area = await this.storageAreaFor(folder);
    const row = await this.documents.insertDocument(actor, folder, area, checked, {
      source: 'upload',
      autoRename: true,
    });
    await this.documents.audit(actor, 'document.created', row, { type: input.type });
    await this.ctx.activity.documentAdded(actor.principal.userId, row);
    return this.documents.dto(actor.principal, row.id);
  }

  // -------------------------------------------------------------------------
  // Document Server-facing (internal listener)
  // -------------------------------------------------------------------------

  /** File for the Document Server. The token must name exactly this version's URL. */
  async fileForServer(versionId: number, token: string | null) {
    const jwt = this.requireJwt();
    const payload = await jwt.verify(token);
    if (!payload) return null;
    // ONLYOFFICE puts the requested URL either at the top level or under `payload`.
    const inner = (payload.payload ?? payload) as { url?: unknown };
    const expected = `${this.internalBase}/internal/onlyoffice/files/${versionId}`;
    if (str(inner.url) !== expected) return null;
    const v = await this.db('document_versions as v')
      .join('documents as d', 'd.id', 'v.document_id')
      .where('v.id', versionId)
      .whereNull('d.deleted_at')
      .first<{ storage_path: string; size_bytes: number; mime_type: string } | undefined>(
        'v.storage_path',
        'v.size_bytes',
        'v.mime_type',
      );
    if (!v) return null;
    return {
      sizeBytes: Number(v.size_bytes),
      mimeType: v.mime_type,
      stream: () => this.ctx.storage.openRead(v.storage_path),
    };
  }

  /**
   * Save callback (docs/01 §4). Returns the `error` value to answer with: 0 = handled (or nothing
   * to do), 1 = failed, so the Document Server keeps the changes and retries.
   */
  async callback(documentUuid: string, payload: CallbackPayload, meta: RequestMeta): Promise<0 | 1> {
    const key = str(payload.key);
    const status = Number(payload.status);
    const doc = await findDocument(this.db, { uuid: documentUuid });
    if (!doc || !key) {
      this.ctx.logger.warn({ documentUuid, status }, 'ONLYOFFICE callback for an unknown document');
      return 0;
    }
    switch (status) {
      case CB.editing:
        await this.updatePresence(doc.id, key, await this.userIds(payload.users));
        return 0;
      case CB.closed:
        await this.updatePresence(doc.id, key, []);
        return 0;
      case CB.saveError:
      case CB.forceSaveError:
        // Phase 8 notifies the last editors; the current version stays as it is.
        this.ctx.logger.error({ documentId: doc.id, status }, 'ONLYOFFICE reported a save error');
        await this.db('onlyoffice_callbacks')
          .insert({
            document_id: doc.id,
            doc_key: key,
            status,
            payload_hash: this.payloadHash(status, payload),
            outcome: 'failed',
            error_message: 'Document Server reported a save error',
          })
          .onConflict()
          .ignore();
        return 0;
      case CB.save:
      case CB.forceSave:
        return this.save(doc, key, status, payload, meta);
      default:
        return 0;
    }
  }

  private payloadHash(status: number, payload: CallbackPayload): string {
    return createHash('sha256')
      .update(`${status}|${str(payload.url)}|${str(payload.changesurl)}`)
      .digest('hex');
  }

  /** Maps ONLYOFFICE user ids (our user UUIDs) back to internal ids, keeping their order. */
  private async userIds(value: unknown): Promise<number[]> {
    const uuids = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    if (!uuids.length) return [];
    const rows = await this.db('users')
      .whereIn('uuid', uuids.slice(0, 100))
      .select<{ id: number; uuid: string }[]>('id', 'uuid');
    const byUuid = new Map(rows.map((r) => [r.uuid, r.id]));
    return uuids.map((u) => byUuid.get(u)).filter((id): id is number => id !== undefined);
  }

  private async updatePresence(documentId: number, key: string, connected: number[]): Promise<void> {
    const now = new Date();
    await this.db.transaction(async (trx) => {
      for (const userId of new Set(connected)) {
        await trx('document_collaborators')
          .insert({
            document_id: documentId,
            user_id: userId,
            edit_key: key,
            mode: 'edit',
            connected_at: now,
            last_seen_at: now,
            disconnected_at: null,
          })
          .onConflict(['document_id', 'user_id', 'edit_key'])
          .merge({ last_seen_at: now, disconnected_at: null });
      }
      const gone = trx('document_collaborators')
        .where({ document_id: documentId, edit_key: key })
        .whereNull('disconnected_at');
      if (connected.length) gone.whereNotIn('user_id', connected);
      await gone.update({ disconnected_at: now });
    });
  }

  /** Claims a save callback. 'done' = already handled, 'busy' = another attempt is running. */
  private async claim(
    doc: DocumentRow,
    key: string,
    status: number,
    hash: string,
  ): Promise<{ state: 'go'; id: number } | { state: 'done' | 'busy' }> {
    try {
      const [id] = await this.db('onlyoffice_callbacks').insert({
        document_id: doc.id,
        doc_key: key,
        status,
        payload_hash: hash,
        outcome: 'processing',
      });
      return { state: 'go', id: id! };
    } catch (err) {
      if (!isDuplicateKey(err, 'uq_oo_callbacks_dedupe')) throw err;
    }
    return this.db.transaction(async (trx) => {
      const row = await trx('onlyoffice_callbacks')
        .where({ doc_key: key, status, payload_hash: hash })
        .forUpdate()
        .first<{ id: number; outcome: string; updated_at: Date }>('id', 'outcome', 'updated_at');
      if (row.outcome === 'ok' || row.outcome === 'ignored') return { state: 'done' as const };
      if (row.outcome === 'processing' && Date.now() - row.updated_at.getTime() < STALE_CLAIM_MS) {
        return { state: 'busy' as const };
      }
      await trx('onlyoffice_callbacks')
        .where({ id: row.id })
        .update({ outcome: 'processing', error_message: null, updated_at: trx.fn.now() });
      return { state: 'go' as const, id: row.id };
    });
  }

  private async save(
    doc: DocumentRow,
    key: string,
    status: number,
    payload: CallbackPayload,
    meta: RequestMeta,
  ): Promise<0 | 1> {
    const claim = await this.claim(doc, key, status, this.payloadHash(status, payload));
    if (claim.state !== 'go') return claim.state === 'done' ? 0 : 1;
    const claimId = claim.id;
    try {
      if (doc.deleted_at) {
        await this.db('onlyoffice_callbacks')
          .where({ id: claimId })
          .update({ outcome: 'ignored', error_message: 'Document is in the recycle bin' });
        return 0;
      }
      // Who saved: users[0] is the last editor; history.changes lists everyone who edited.
      const editors = await this.userIds(payload.users);
      const history = payload.history as { changes?: { user?: { id?: unknown } }[] } | undefined;
      const changers = await this.userIds((history?.changes ?? []).map((c) => c.user?.id));
      const saverId = editors[0] ?? changers.at(-1) ?? doc.owner_id;
      const actor: Actor = { principal: await loadPrincipal(this.db, saverId), meta };

      const file = await this.download(actor, doc, str(payload.url));
      const current = await this.db('documents')
        .where({ id: doc.id })
        .first<{ edit_key: string | null }>('edit_key');
      const staleSession = current.edit_key !== key;
      const versionNumber = await this.documents.addVersion(actor, doc, file, {
        source: 'onlyoffice',
        contributors: [...new Set([...editors, ...changers])],
        // A force-save keeps the session (and its key); a final save starts a new one.
        keepEditKey: status === CB.forceSave && !staleSession,
      });
      const version = await this.db('document_versions')
        .where({ document_id: doc.id, version_number: versionNumber })
        .first<{ id: number }>('id');
      await this.db('onlyoffice_callbacks')
        .where({ id: claimId })
        .update({ outcome: 'ok', version_id: version.id, error_message: null });
      if (status === CB.save) await this.updatePresence(doc.id, key, []);
      if (staleSession) {
        this.ctx.logger.warn(
          { documentId: doc.id, versionNumber },
          'ONLYOFFICE saved a session that started before another change; kept as a new version',
        );
      }
      return 0;
    } catch (err) {
      const message =
        err instanceof CallbackFailure || err instanceof AppError ? err.message : 'Unexpected error';
      this.ctx.logger.error(
        { err, documentId: doc.id, status },
        'ONLYOFFICE save failed; the server will retry',
      );
      await this.db('onlyoffice_callbacks')
        .where({ id: claimId })
        .update({ outcome: 'failed', error_message: message.slice(0, 1000) })
        .catch(() => undefined);
      return 1;
    }
  }

  /**
   * Downloads the edited file into Temporary/ and runs the upload checks on it (size, magic bytes,
   * malware). Only the Document Server's own origin is ever fetched (no SSRF via `url`).
   */
  private async download(actor: Actor, doc: DocumentRow, url: string) {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new CallbackFailure('The callback has no valid file URL');
    }
    if (target.origin !== new URL(this.ctx.env.ONLYOFFICE_INTERNAL_URL).origin) {
      throw new CallbackFailure('The file URL is not on the document server');
    }
    const res = await fetch(target, {
      redirect: 'error',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    }).catch((err: unknown) => {
      throw new CallbackFailure(`Download failed: ${(err as Error).message}`);
    });
    if (!res.ok || !res.body) throw new CallbackFailure(`Download failed with HTTP ${res.status}`);
    const expected = res.headers.get('content-length');
    const maxBytes = await this.ctx.settings.get('max_upload_bytes');
    let checked;
    try {
      checked = await this.documents.checkFile(
        actor,
        { filename: doc.name, stream: Readable.fromWeb(res.body as WebReadableStream<Uint8Array>) },
        maxBytes,
      );
    } catch (err) {
      throw new CallbackFailure(`Download failed: ${(err as Error).message}`);
    }
    if ('code' in checked) throw new CallbackFailure(`${checked.code}: ${checked.message}`);
    if (
      checked.extension !== doc.extension ||
      (expected !== null && Number(expected) !== checked.sizeBytes)
    ) {
      await this.ctx.storage.discard(checked.tempPath);
      throw new CallbackFailure(
        checked.extension !== doc.extension
          ? 'The saved file has a different type'
          : 'The download was incomplete',
      );
    }
    return checked;
  }
}
