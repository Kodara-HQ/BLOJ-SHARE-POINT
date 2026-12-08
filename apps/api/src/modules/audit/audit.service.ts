import type { Knex } from 'knex';
import type { Logger } from '../../lib/logger.js';

export interface AuditEvent {
  actorId?: number | null;
  action: string;
  entityType?: string;
  entityId?: number | null;
  entityLabel?: string;
  departmentId?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
}

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/** Append-only audit trail. Never throws: a failed audit write is logged, not surfaced to the user. */
export class AuditService {
  constructor(
    private readonly db: Knex,
    private readonly logger: Logger,
  ) {}

  async record(event: AuditEvent, trx?: Knex.Transaction): Promise<void> {
    try {
      await (trx ?? this.db)('activity_logs').insert({
        actor_id: event.actorId ?? null,
        action: event.action,
        entity_type: event.entityType ?? null,
        entity_id: event.entityId ?? null,
        entity_label: event.entityLabel?.slice(0, 255) ?? null,
        department_id: event.departmentId ?? null,
        ip_address: event.ip ?? null,
        user_agent: event.userAgent?.slice(0, 500) ?? null,
        details: event.details ? JSON.stringify(event.details) : null,
      });
    } catch (err) {
      this.logger.error({ err, action: event.action }, 'Failed to write audit log');
    }
  }
}
