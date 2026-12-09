import type { Knex } from 'knex';
import type { RealtimeHub } from '../realtime/realtime.hub.js';
import {
  categoryOf,
  emailPrefs,
  NOTIFICATION_CATEGORIES,
  typePrefix,
  type EmailPrefs,
  type NotificationCategory,
} from './categories.js';

export type NotificationEntity = 'document' | 'folder' | 'approval';

export interface NotificationInput {
  type: string;
  title: string;
  body?: string | null;
  entityType?: NotificationEntity | null;
  entityUuid?: string | null;
  actorId?: number | null;
  data?: Record<string, unknown>;
}

export interface NotificationDto {
  id: number;
  type: string;
  category: NotificationCategory;
  title: string;
  body: string | null;
  entityType: NotificationEntity | null;
  entityUuid: string | null;
  /** In-app path to open, or null when there is nothing to open. */
  link: string | null;
  actor: { uuid: string; displayName: string } | null;
  read: boolean;
  createdAt: string;
}

interface Row {
  id: number;
  type: string;
  title: string;
  body: string | null;
  entity_type: NotificationEntity | null;
  entity_uuid: string | null;
  read_at: Date | null;
  created_at: Date;
  a_uuid: string | null;
  a_first: string | null;
  a_last: string | null;
}

export function linkFor(entityType: string | null, uuid: string | null): string | null {
  if (!uuid) return null;
  switch (entityType) {
    case 'approval':
      return `/approvals/${uuid}`;
    case 'document':
      return `/documents/${uuid}`;
    case 'folder':
      return `/folders/${uuid}`;
    default:
      return null;
  }
}

const PAGE = 30;

/**
 * The notification inbox (docs/04 §3.9). `notify` stores one row per recipient, pushes
 * `notification:new` to their open browsers once the write is committed, and marks the row for the
 * email job when the recipient wants email for that category. The actor is never notified, and
 * only active accounts receive anything.
 */
export class NotificationsService {
  constructor(
    private readonly db: Knex,
    private readonly realtime: RealtimeHub,
  ) {}

  /** Recipients may include null (a deleted account): those are skipped. */
  async notify(userIds: Iterable<number | null>, n: NotificationInput, trx: Knex = this.db): Promise<number> {
    const ids = [...new Set(userIds)].filter((id): id is number => id !== null && id !== n.actorId);
    if (!ids.length) return 0;
    const users = await trx('users')
      .whereIn('id', ids)
      .where({ status: 'active' })
      .select<{ id: number; notification_prefs: unknown }[]>('id', 'notification_prefs');
    if (!users.length) return 0;
    const category = categoryOf(n.type);
    await trx('notifications').insert(
      users.map((u) => ({
        user_id: u.id,
        type: n.type,
        title: n.title.slice(0, 200),
        body: n.body?.slice(0, 1000) ?? null,
        entity_type: n.entityType ?? null,
        entity_uuid: n.entityUuid ?? null,
        actor_id: n.actorId ?? null,
        data: n.data ? JSON.stringify(n.data) : null,
        email_pending: emailPrefs(u.notification_prefs)[category] ? 1 : 0,
      })),
    );
    const push = () =>
      this.realtime.toUsers(
        users.map((u) => u.id),
        'notification:new',
        {
          type: n.type,
          category,
          title: n.title.slice(0, 200),
          link: linkFor(n.entityType ?? null, n.entityUuid ?? null),
        },
      );
    const t = trx as unknown as Partial<Knex.Transaction>;
    // Inside a transaction, only announce once it has committed.
    if (t.isTransaction && t.executionPromise) t.executionPromise.then(push, () => undefined);
    else push();
    return users.length;
  }

  async list(
    userId: number,
    q: { unread?: boolean; category?: NotificationCategory; before?: number; limit?: number },
  ): Promise<{ items: NotificationDto[]; nextCursor: number | null }> {
    const limit = Math.min(q.limit ?? PAGE, 100);
    const query = this.db('notifications as n')
      .leftJoin('users as a', 'a.id', 'n.actor_id')
      .where('n.user_id', userId)
      .orderBy('n.id', 'desc')
      .limit(limit + 1)
      .select<Row[]>(
        'n.id',
        'n.type',
        'n.title',
        'n.body',
        'n.entity_type',
        'n.entity_uuid',
        'n.read_at',
        'n.created_at',
        'a.uuid as a_uuid',
        'a.first_name as a_first',
        'a.last_name as a_last',
      );
    if (q.unread) void query.whereNull('n.read_at');
    if (q.before) void query.where('n.id', '<', q.before);
    if (q.category) {
      const others = NOTIFICATION_CATEGORIES.filter((c) => c !== q.category && c !== 'documents');
      if (q.category === 'documents') {
        // "documents" is the catch-all: anything not claimed by another category.
        for (const c of others) void query.whereNot('n.type', 'like', `${typePrefix(c)}%`);
      } else void query.where('n.type', 'like', `${typePrefix(q.category)}%`);
    }
    const rows = await query;
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        id: Number(r.id),
        type: r.type,
        category: categoryOf(r.type),
        title: r.title,
        body: r.body,
        entityType: r.entity_type,
        entityUuid: r.entity_uuid,
        link: linkFor(r.entity_type, r.entity_uuid),
        actor: r.a_uuid ? { uuid: r.a_uuid, displayName: `${r.a_first} ${r.a_last}` } : null,
        read: r.read_at !== null,
        createdAt: new Date(r.created_at).toISOString(),
      })),
      nextCursor: rows.length > limit ? Number(page[page.length - 1]!.id) : null,
    };
  }

  async unreadCount(userId: number): Promise<number> {
    const row = await this.db('notifications')
      .where({ user_id: userId })
      .whereNull('read_at')
      .count<{ n: number }[]>({ n: '*' });
    return Number(row[0]?.n ?? 0);
  }

  /** Marks some (or all) of the user's notifications read; other ids are ignored. */
  async markRead(userId: number, target: { ids: number[] } | { all: true }): Promise<number> {
    const query = this.db('notifications').where({ user_id: userId }).whereNull('read_at');
    if ('ids' in target) {
      if (!target.ids.length) return 0;
      void query.whereIn('id', target.ids);
    }
    const n = await query.update({ read_at: new Date() });
    // Other open tabs update their badge.
    if (n) this.realtime.toUsers([userId], 'notification:read', {});
    return n;
  }

  async preferences(userId: number): Promise<{ email: EmailPrefs }> {
    const row = await this.db('users')
      .where({ id: userId })
      .first<{ notification_prefs: unknown }>('notification_prefs');
    return { email: emailPrefs(row?.notification_prefs) };
  }

  async setPreferences(userId: number, email: Partial<EmailPrefs>): Promise<{ email: EmailPrefs }> {
    const current = (await this.preferences(userId)).email;
    const next = { ...current };
    for (const c of NOTIFICATION_CATEGORIES) if (typeof email[c] === 'boolean') next[c] = email[c];
    await this.db('users')
      .where({ id: userId })
      .update({ notification_prefs: JSON.stringify({ email: next }) });
    // Stop pending emails for categories just switched off.
    const off = NOTIFICATION_CATEGORIES.filter((c) => !next[c]);
    if (off.length) {
      const q = this.db('notifications').where({ user_id: userId, email_pending: 1 });
      void q.where((w) => {
        for (const c of off) {
          if (c === 'documents') {
            void w.orWhere((d) => {
              for (const o of NOTIFICATION_CATEGORIES.filter((x) => x !== 'documents'))
                void d.whereNot('type', 'like', `${typePrefix(o)}%`);
            });
          } else void w.orWhere('type', 'like', `${typePrefix(c)}%`);
        }
      });
      await q.update({ email_pending: 0 });
    }
    return { email: next };
  }
}
