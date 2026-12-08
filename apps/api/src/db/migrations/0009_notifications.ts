import type { Knex } from 'knex';
import { runStatements } from '../sql.js';

/**
 * Phase 8: notification delivery.
 * - users.notification_prefs: per-category email choices (null = defaults, see notifications/categories.ts).
 * - notifications.email_pending: the email outbox. Set at insert time when the recipient wants
 *   email for that category; the mail job clears it (and sets emailed_at when it actually sends).
 * - approval_steps.reminded_at: the overdue reminder is sent once per step.
 */
export const tables = [] as const;

const upStatements: string[] = [
  `ALTER TABLE users ADD COLUMN notification_prefs JSON NULL`,
  `ALTER TABLE notifications
     ADD COLUMN email_pending TINYINT(1) NOT NULL DEFAULT 0,
     ADD KEY ix_notifications_email (email_pending, created_at)`,
  `ALTER TABLE approval_steps ADD COLUMN reminded_at DATETIME NULL`,
];

const downStatements: string[] = [
  `ALTER TABLE approval_steps DROP COLUMN reminded_at`,
  `ALTER TABLE notifications DROP INDEX ix_notifications_email, DROP COLUMN email_pending`,
  `ALTER TABLE users DROP COLUMN notification_prefs`,
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
