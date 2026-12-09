/**
 * External share links (docs/03 "External share links", docs/04 §3.6). Off by default: every call
 * fails with EXTERNAL_SHARING_DISABLED unless `external_sharing_enabled` is on, and a link stops
 * working the moment the setting is turned off again.
 *
 * - Only people holding `sharing.external` (Super Admin by default) can create links, and only on
 *   documents they can share. Confidential documents can't be shared externally.
 * - The token is shown once; only its SHA-256 is stored. Expiry is mandatory (≤ 30 days).
 * - Optional password (Argon2id) and download cap. Public access is rate-limited and audited.
 */
import { createHash, randomBytes } from 'node:crypto';
import { fileTypeFor } from '@dmcs/shared';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../auth/passwords.js';
import { LibraryBase, type Actor } from '../library/library.base.js';
import { findDocument, findFolder, type UserRef } from '../library/library.repo.js';
import { pathIds } from '../rbac/policy.js';
import { adminScope, type Principal } from '../rbac/principal.js';

export const MAX_EXTERNAL_LINK_DAYS = 30;
const PREVIEWABLE = ['pdf', 'image', 'text'];

interface LinkRow {
  id: number;
  document_id: number;
  token_hash: string;
  password_hash: string | null;
  can_download: number;
  max_downloads: number | null;
  download_count: number;
  expires_at: Date;
  created_by: number | null;
  created_at: Date;
  revoked_at: Date | null;
}

export interface ExternalLinkDto {
  id: number;
  canDownload: boolean;
  hasPassword: boolean;
  maxDownloads: number | null;
  downloadCount: number;
  expiresAt: string;
  status: 'active' | 'expired' | 'exhausted';
  createdBy: UserRef | null;
  createdAt: string;
}

export interface PublicLinkDto {
  name: string;
  extension: string;
  sizeBytes: number;
  expiresAt: string;
  canDownload: boolean;
  canPreview: boolean;
  requiresPassword: boolean;
}

const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
const disabled = () =>
  new AppError(403, 'EXTERNAL_SHARING_DISABLED', 'External sharing is turned off for this organisation');
/** One answer for unknown, revoked, expired and exhausted links, so tokens can't be probed. */
const linkGone = () => notFound('LINK_NOT_FOUND', 'This link doesn’t exist or has expired');

export class ExternalLinksService extends LibraryBase {
  async enabled(): Promise<boolean> {
    return Boolean(await this.ctx.settings.get('external_sharing_enabled'));
  }

  async settingsFor(
    p: Principal,
  ): Promise<{ externalSharingEnabled: boolean; canCreateExternalLinks: boolean }> {
    const on = await this.enabled();
    return {
      externalSharingEnabled: on,
      canCreateExternalLinks: on && adminScope(p, 'sharing.external') !== null,
    };
  }

  private async assertCanManage(p: Principal): Promise<void> {
    if (!(await this.enabled())) throw disabled();
    if (!adminScope(p, 'sharing.external')) throw forbidden('You can’t create external links');
  }

  private async isConfidential(folderId: number): Promise<boolean> {
    const folder = await findFolder(this.db, { id: folderId });
    if (!folder) return true;
    const hit = await this.db('folders')
      .whereIn('id', pathIds(folder.path))
      .where('is_confidential', 1)
      .first('id');
    return Boolean(hit);
  }

  async create(
    actor: Actor,
    input: {
      documentUuid: string;
      expiresAt: Date;
      canDownload: boolean;
      password?: string | null;
      maxDownloads?: number | null;
    },
  ): Promise<{ link: ExternalLinkDto; token: string }> {
    const p = actor.principal;
    await this.assertCanManage(p);
    const { row, perms } = await this.documentFor(this.resolver(p), input.documentUuid, 'document.share');
    if (input.canDownload && !perms.has('document.download')) {
      throw new AppError(
        403,
        'GRANT_EXCEEDS_OWN_ACCESS',
        'You can only give others access you have yourself',
      );
    }
    if (await this.isConfidential(row.folder_id)) {
      throw forbidden('Documents in confidential folders can’t be shared outside the organisation');
    }
    const now = Date.now();
    if (input.expiresAt.getTime() <= now + 60_000) {
      throw badRequest('EXPIRY_IN_PAST', 'The expiry date must be in the future');
    }
    if (input.expiresAt.getTime() > now + MAX_EXTERNAL_LINK_DAYS * 86_400_000) {
      throw badRequest('EXPIRY_TOO_FAR', `External links can last at most ${MAX_EXTERNAL_LINK_DAYS} days`);
    }

    const token = randomBytes(32).toString('base64url');
    const [id] = await this.db('external_share_links').insert({
      document_id: row.id,
      token_hash: hashToken(token),
      password_hash: input.password ? await hashPassword(input.password) : null,
      can_download: input.canDownload ? 1 : 0,
      max_downloads: input.maxDownloads ?? null,
      expires_at: input.expiresAt,
      created_by: p.userId,
    });
    await this.ctx.audit.record({
      actorId: p.userId,
      action: 'external_link.created',
      entityType: 'document',
      entityId: row.id,
      entityLabel: row.name,
      departmentId: row.department_id,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: {
        uuid: row.uuid,
        linkId: id,
        canDownload: input.canDownload,
        hasPassword: Boolean(input.password),
        expiresAt: input.expiresAt.toISOString(),
      },
    });
    const link = await this.db('external_share_links').where({ id }).first<LinkRow>('*');
    return { link: (await this.dtos([link]))[0]!, token };
  }

  async list(p: Principal, documentUuid: string): Promise<ExternalLinkDto[]> {
    const { row } = await this.documentFor(this.resolver(p), documentUuid, 'document.share');
    const rows = await this.db('external_share_links')
      .where({ document_id: row.id })
      .whereNull('revoked_at')
      .orderBy('created_at', 'desc')
      .select<LinkRow[]>('*');
    return this.dtos(rows);
  }

  async revoke(actor: Actor, id: number): Promise<void> {
    const link = await this.db('external_share_links')
      .where({ id })
      .whereNull('revoked_at')
      .first<LinkRow | undefined>('*');
    if (!link) throw notFound('LINK_NOT_FOUND', 'Link not found');
    const doc = await findDocument(this.db, { id: link.document_id });
    if (!doc) throw notFound('LINK_NOT_FOUND', 'Link not found');
    const perms = await this.resolver(actor.principal).document(doc);
    // Revoking is always allowed (even with the setting off), to the creator or a permission manager.
    const allowed =
      perms.has('document.manage_permissions') ||
      (link.created_by === actor.principal.userId && perms.has('document.view'));
    if (!allowed) throw forbidden();
    await this.db('external_share_links').where({ id }).update({ revoked_at: this.db.fn.now() });
    await this.ctx.audit.record({
      actorId: actor.principal.userId,
      action: 'external_link.revoked',
      entityType: 'document',
      entityId: doc.id,
      entityLabel: doc.name,
      departmentId: doc.department_id,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { uuid: doc.uuid, linkId: id },
    });
  }

  private async dtos(rows: LinkRow[]): Promise<ExternalLinkDto[]> {
    const ids = [...new Set(rows.map((r) => r.created_by))].filter((id): id is number => id !== null);
    const users = ids.length
      ? await this.db('users')
          .whereIn('id', ids)
          .select<{ id: number; uuid: string; first_name: string; last_name: string }[]>(
            'id',
            'uuid',
            'first_name',
            'last_name',
          )
      : [];
    const byId = new Map(
      users.map((u) => [u.id, { uuid: u.uuid, displayName: `${u.first_name} ${u.last_name}` }]),
    );
    const now = new Date();
    return rows.map((r) => ({
      id: r.id,
      canDownload: Boolean(r.can_download),
      hasPassword: r.password_hash !== null,
      maxDownloads: r.max_downloads,
      downloadCount: r.download_count,
      expiresAt: new Date(r.expires_at).toISOString(),
      status:
        new Date(r.expires_at) <= now
          ? 'expired'
          : r.max_downloads !== null && r.download_count >= r.max_downloads
            ? 'exhausted'
            : 'active',
      createdBy: (r.created_by === null ? undefined : byId.get(r.created_by)) ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  // -------------------------------------------------------------------------
  // Public access (no account)
  // -------------------------------------------------------------------------

  /** A usable link and its live document, or LINK_NOT_FOUND. */
  private async usable(token: string) {
    if (!(await this.enabled())) throw linkGone();
    const link = await this.db('external_share_links')
      .where({ token_hash: hashToken(token) })
      .first<LinkRow | undefined>('*');
    if (
      !link ||
      link.revoked_at !== null ||
      new Date(link.expires_at) <= new Date() ||
      (link.max_downloads !== null && link.download_count >= link.max_downloads)
    ) {
      throw linkGone();
    }
    const doc = await findDocument(this.db, { id: link.document_id });
    if (!doc || doc.deleted_at !== null || doc.current_version_id === null) throw linkGone();
    const folder = await findFolder(this.db, { id: doc.folder_id });
    if (!folder || folder.deleted_at !== null) throw linkGone();
    // Confidential status may have been switched on after the link was made.
    if (await this.isConfidential(doc.folder_id)) throw linkGone();
    return { link, doc };
  }

  async describe(token: string): Promise<PublicLinkDto> {
    const { link, doc } = await this.usable(token);
    return {
      name: doc.name,
      extension: doc.extension,
      sizeBytes: Number(doc.size_bytes),
      expiresAt: new Date(link.expires_at).toISOString(),
      canDownload: Boolean(link.can_download),
      canPreview: PREVIEWABLE.includes(fileTypeFor(doc.extension)?.kind ?? ''),
      requiresPassword: link.password_hash !== null,
    };
  }

  /** Checks the password and returns the current version for streaming. */
  async open(
    token: string,
    opts: { password?: string | null; inline: boolean },
    meta: { ip: string | null; userAgent: string | null },
  ) {
    const { link, doc } = await this.usable(token);
    if (link.password_hash !== null) {
      if (!opts.password) throw new AppError(401, 'LINK_PASSWORD_REQUIRED', 'This link needs a password');
      if (!(await verifyPassword(link.password_hash, opts.password))) {
        throw new AppError(401, 'LINK_PASSWORD_INVALID', 'That password isn’t right');
      }
    } else if (opts.password) {
      await verifyAgainstDummy(opts.password); // same timing either way
    }
    const kind = fileTypeFor(doc.extension)?.kind ?? '';
    if (opts.inline && !PREVIEWABLE.includes(kind)) {
      throw badRequest('PREVIEW_UNAVAILABLE', 'This file type can’t be previewed in the browser');
    }
    if (!opts.inline) {
      if (!link.can_download) throw forbidden('This link only allows viewing');
      const counted = await this.db('external_share_links')
        .where({ id: link.id })
        .where((q) => q.whereNull('max_downloads').orWhereRaw('download_count < max_downloads'))
        .increment('download_count', 1);
      if (!counted) throw linkGone();
    }
    const version = await this.db('document_versions')
      .where({ id: doc.current_version_id })
      .first<{ storage_path: string; mime_type: string; size_bytes: number }>(
        'storage_path',
        'mime_type',
        'size_bytes',
      );
    if (!(await this.ctx.storage.exists(version.storage_path))) {
      this.ctx.logger.error({ documentId: doc.id }, 'Version blob is missing from storage');
      throw new AppError(500, 'BLOB_MISSING', 'The file is missing from storage');
    }
    await this.ctx.audit.record({
      actorId: null,
      action: opts.inline ? 'external_link.viewed' : 'external_link.downloaded',
      entityType: 'document',
      entityId: doc.id,
      entityLabel: doc.name,
      departmentId: doc.department_id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      details: { uuid: doc.uuid, linkId: link.id },
    });
    return {
      name: doc.name,
      mimeType: version.mime_type,
      sizeBytes: Number(version.size_bytes),
      extension: doc.extension,
      stream: () => this.ctx.storage.openRead(version.storage_path),
    };
  }
}
