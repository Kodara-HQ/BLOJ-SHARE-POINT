import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import type { DocumentRow, FolderRow } from '../library/library.repo.js';
import { PermissionResolver } from '../library/permissions.js';
import { loadPrincipal } from '../rbac/principal.js';

export type PrincipalRef = { type: 'user' | 'department' | 'group' | 'role'; id: number };
type Item = { kind: 'document' | 'folder'; id: number; uuid: string; name: string };

/**
 * Who hears about what (docs/03 §10). People "follow" an item by owning it or adding it to their
 * favourites; following a folder covers new uploads into it. Recipients who can no longer see the
 * item are dropped, so a notification never reveals a name the recipient couldn't look up.
 */
export class ActivityNotifier {
  private readonly db: Knex;

  constructor(private readonly ctx: AppContext) {
    this.db = ctx.db;
  }

  /** Never fails the action that triggered it: errors are logged. */
  private async safely(what: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.ctx.logger.error({ err, what }, 'Failed to send notifications');
    }
  }

  private async name(userId: number): Promise<string> {
    const u = await this.db('users')
      .where({ id: userId })
      .first<{ first_name: string; last_name: string } | undefined>('first_name', 'last_name');
    return u ? `${u.first_name} ${u.last_name}` : 'Someone';
  }

  private async favouriters(kind: 'document' | 'folder', id: number): Promise<number[]> {
    return (
      await this.db('favourites')
        .where(kind === 'document' ? { document_id: id } : { folder_id: id })
        .select<{ user_id: number }[]>('user_id')
    ).map((r) => r.user_id);
  }

  /** Keeps the users who can view the folder (or document) given. */
  private async canView(
    userIds: number[],
    check: { folderId: number } | { document: DocumentRow },
  ): Promise<number[]> {
    const out: number[] = [];
    let folder: FolderRow | undefined;
    if ('folderId' in check)
      folder = await this.db('folders').where({ id: check.folderId }).first<FolderRow>();
    for (const id of new Set(userIds)) {
      const resolver = new PermissionResolver(this.db, await loadPrincipal(this.db, id));
      const perms =
        'document' in check
          ? await resolver.document(check.document)
          : folder
            ? await resolver.folder(folder)
            : null;
      if (perms?.has('document.view') && !perms.has('document.restore')) out.push(id);
    }
    return out;
  }

  /** Active members of a department (primary department or a role held there). */
  private async departmentMembers(departmentId: number): Promise<number[]> {
    return (
      await this.db('users')
        .where({ status: 'active' })
        .where((w) =>
          w
            .where({ department_id: departmentId })
            .orWhereIn('id', this.db('user_roles').where({ department_id: departmentId }).select('user_id')),
        )
        .select<{ id: number }[]>('id')
    ).map((r) => r.id);
  }

  async members(p: PrincipalRef): Promise<number[]> {
    switch (p.type) {
      case 'user':
        return [p.id];
      case 'department':
        return this.departmentMembers(p.id);
      case 'group':
        return (
          await this.db('user_group_members')
            .where({ group_id: p.id })
            .select<{ user_id: number }[]>('user_id')
        ).map((r) => r.user_id);
      default:
        // Role-wide entries can cover most of the company; they don't notify individuals.
        return [];
    }
  }

  /** A new document in a folder: the folder's owner (not for library roots) and its followers. */
  async documentAdded(actorId: number, doc: DocumentRow): Promise<void> {
    await this.safely('document.uploaded', async () => {
      const folder = await this.db('folders').where({ id: doc.folder_id }).first<FolderRow>();
      const candidates = [
        ...(await this.favouriters('folder', folder.id)),
        ...(folder.parent_id !== null ? [folder.owner_id] : []),
      ];
      const to = await this.canView(
        candidates.filter((id) => id !== actorId),
        { document: doc },
      );
      await this.ctx.notifications.notify(to, {
        type: 'document.uploaded',
        title: `${await this.name(actorId)} added “${doc.name}” to “${folder.name}”`,
        entityType: 'document',
        entityUuid: doc.uuid,
        actorId,
      });
    });
  }

  /** A new version (upload, online edit or restore): the owner and the document's followers. */
  async documentUpdated(
    actorId: number,
    doc: DocumentRow,
    versionNumber: number,
    how: 'upload' | 'onlyoffice' | 'restore',
  ): Promise<void> {
    await this.safely('document.updated', async () => {
      const candidates = [doc.owner_id, ...(await this.favouriters('document', doc.id))];
      const to = await this.canView(
        candidates.filter((id) => id !== actorId),
        { document: doc },
      );
      const verb =
        how === 'restore'
          ? 'restored an earlier version of'
          : how === 'onlyoffice'
            ? 'edited'
            : 'uploaded a new version of';
      await this.ctx.notifications.notify(to, {
        type: 'document.updated',
        title: `${await this.name(actorId)} ${verb} “${doc.name}”`,
        body: `Now at version ${versionNumber}.`,
        entityType: 'document',
        entityUuid: doc.uuid,
        actorId,
        data: { versionNumber },
      });
    });
  }

  /**
   * An item moved to the Recycle Bin: its owner and followers. Call before favourites are cleared.
   * Visibility is checked on the containing folder; links go to the Recycle Bin.
   */
  async itemDeleted(
    actorId: number,
    item: Item,
    ownerId: number,
    containerFolderId: number,
    isRoot = false,
  ): Promise<void> {
    await this.safely(`${item.kind}.deleted`, async () => {
      const candidates = [...(isRoot ? [] : [ownerId]), ...(await this.favouriters(item.kind, item.id))];
      const to = await this.canView(
        candidates.filter((id) => id !== actorId),
        { folderId: containerFolderId },
      );
      await this.ctx.notifications.notify(to, {
        type: `document.deleted`,
        title: `${await this.name(actorId)} moved ${item.kind === 'folder' ? 'the folder ' : ''}“${item.name}” to the Recycle Bin`,
        actorId,
        data: { kind: item.kind, uuid: item.uuid },
      });
    });
  }

  /** New shares: everyone the share reaches. */
  async shared(
    actorId: number,
    item: Item,
    recipients: PrincipalRef[],
    opts: { canEdit: boolean; message?: string | null },
  ): Promise<void> {
    await this.safely('share.received', async () => {
      const to = new Set<number>();
      for (const r of recipients) for (const id of await this.members(r)) to.add(id);
      const what = item.kind === 'folder' ? `the folder “${item.name}”` : `“${item.name}”`;
      await this.ctx.notifications.notify(to, {
        type: 'share.received',
        title: `${await this.name(actorId)} shared ${what} with you`,
        body: [opts.canEdit ? 'You can edit it.' : 'You can view it.', opts.message?.trim() || null]
          .filter(Boolean)
          .join(' '),
        entityType: item.kind,
        entityUuid: item.uuid,
        actorId,
      });
    });
  }

  /** ACL changes: the people the entry covers, and the item's owner. */
  async permissionChanged(
    actorId: number,
    item: Item & { ownerId: number; isRoot: boolean },
    principal: PrincipalRef,
    change: 'granted' | 'changed' | 'revoked',
  ): Promise<void> {
    await this.safely(`permission.${change}`, async () => {
      const actor = await this.name(actorId);
      const what = item.kind === 'folder' ? `the folder “${item.name}”` : `“${item.name}”`;
      const affected = new Set(await this.members(principal));
      const title = {
        granted: `${actor} gave you access to ${what}`,
        changed: `${actor} changed your access to ${what}`,
        revoked: `${actor} removed your access to ${what}`,
      }[change];
      await this.ctx.notifications.notify(affected, {
        type: `permission.${change}`,
        title,
        // After a removal there may be nothing left to open.
        ...(change === 'revoked' ? {} : { entityType: item.kind, entityUuid: item.uuid }),
        actorId,
      });
      if (!item.isRoot && !affected.has(item.ownerId)) {
        await this.ctx.notifications.notify([item.ownerId], {
          type: 'permission.changed',
          title: `${actor} changed who can access ${what}`,
          entityType: item.kind,
          entityUuid: item.uuid,
          actorId,
        });
      }
    });
  }
}
