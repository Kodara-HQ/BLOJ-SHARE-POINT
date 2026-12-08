import type { Knex } from 'knex';

export interface NotificationInput {
  type: string;
  title: string;
  body?: string | null;
  entityType?: 'document' | 'folder' | 'approval' | 'share' | null;
  entityUuid?: string | null;
  actorId?: number | null;
  data?: Record<string, unknown>;
}

/**
 * In-app notifications (the `notifications` table). Phase 7 writes them; Phase 8 adds the inbox,
 * email delivery and live push. The actor is never notified about their own action.
 */
export class NotificationsService {
  constructor(private readonly db: Knex) {}

  async notify(userIds: Iterable<number>, n: NotificationInput, trx: Knex = this.db): Promise<number> {
    const recipients = [...new Set(userIds)].filter((id) => id !== n.actorId);
    if (!recipients.length) return 0;
    await trx('notifications').insert(
      recipients.map((user_id) => ({
        user_id,
        type: n.type,
        title: n.title.slice(0, 200),
        body: n.body?.slice(0, 1000) ?? null,
        entity_type: n.entityType ?? null,
        entity_uuid: n.entityUuid ?? null,
        actor_id: n.actorId ?? null,
        data: n.data ? JSON.stringify(n.data) : null,
      })),
    );
    return recipients.length;
  }
}
