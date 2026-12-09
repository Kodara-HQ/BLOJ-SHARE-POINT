import type { AppContext } from '../../context.js';
import { linkFor } from './notifications.service.js';

/** Give people a minute to see it in the app first; read notifications are not emailed. */
export const EMAIL_DELAY_MS = 60_000;
/** Undeliverable mail is retried for a day, then dropped. */
const GIVE_UP_MS = 24 * 3_600_000;
const BATCH = 500;
const PER_EMAIL = 20;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Pending {
  id: number;
  user_id: number;
  title: string;
  body: string | null;
  entity_type: string | null;
  entity_uuid: string | null;
  read_at: Date | null;
  created_at: Date;
  email: string;
  first_name: string;
  status: string;
}

/**
 * The notification email outbox. Each run sends every recipient at most one email listing their
 * unread notifications that are waiting for email, then clears the outbox flag. Returns the
 * number of emails sent.
 */
export async function sendNotificationEmails(ctx: AppContext, now = new Date()): Promise<number> {
  const rows = await ctx
    .db('notifications as n')
    .join('users as u', 'u.id', 'n.user_id')
    .where('n.email_pending', 1)
    .where('n.created_at', '<=', new Date(now.getTime() - EMAIL_DELAY_MS))
    .orderBy('n.id')
    .limit(BATCH)
    .select<Pending[]>(
      'n.id',
      'n.user_id',
      'n.title',
      'n.body',
      'n.entity_type',
      'n.entity_uuid',
      'n.read_at',
      'n.created_at',
      'u.email',
      'u.first_name',
      'u.status',
    );
  const byUser = new Map<number, Pending[]>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);

  const base = ctx.env.PUBLIC_BASE_URL.replace(/\/$/, '');
  let sent = 0;
  for (const list of byUser.values()) {
    const done = (ids: number[], emailed: boolean) =>
      ctx
        .db('notifications')
        .whereIn('id', ids)
        .update({ email_pending: 0, ...(emailed ? { emailed_at: now } : {}) });
    const unread = list.filter((n) => n.read_at === null);
    const skip = list.filter((n) => n.read_at !== null).map((n) => n.id);
    if (list[0]!.status !== 'active') {
      await done(
        list.map((n) => n.id),
        false,
      );
      continue;
    }
    if (skip.length) await done(skip, false);
    if (!unread.length) continue;

    const shown = unread.slice(0, PER_EMAIL);
    const more = unread.length - shown.length;
    const url = (n: Pending) => `${base}${linkFor(n.entity_type, n.entity_uuid) ?? '/notifications'}`;
    const name = list[0]!.first_name;
    const subject =
      unread.length === 1 ? shown[0]!.title : `${unread.length} new notifications in ${ctx.env.APP_NAME}`;
    const text = [
      `Hello ${name},`,
      '',
      ...shown.flatMap((n) => [`• ${n.title}`, ...(n.body ? [`  ${n.body}`] : []), `  ${url(n)}`, '']),
      ...(more > 0 ? [`…and ${more} more: ${base}/notifications`, ''] : []),
      `Choose which emails you get: ${base}/account/profile`,
    ].join('\n');
    const html = [
      `<p>Hello ${escapeHtml(name)},</p><ul>`,
      ...shown.map(
        (n) =>
          `<li><a href="${escapeHtml(url(n))}">${escapeHtml(n.title)}</a>${n.body ? `<br>${escapeHtml(n.body)}` : ''}</li>`,
      ),
      '</ul>',
      more > 0 ? `<p><a href="${escapeHtml(base)}/notifications">…and ${more} more</a></p>` : '',
      `<p style="color:#64748b;font-size:12px"><a href="${escapeHtml(base)}/account/profile">Choose which emails you get</a></p>`,
    ].join('');
    try {
      await ctx.mailer.send({ to: list[0]!.email, subject: subject.slice(0, 200), text, html });
      await done(
        unread.map((n) => n.id),
        true,
      );
      sent++;
    } catch (err) {
      ctx.logger.error({ err, userId: list[0]!.user_id }, 'Failed to send notification email');
      const stale = unread.filter((n) => now.getTime() - new Date(n.created_at).getTime() > GIVE_UP_MS);
      if (stale.length)
        await done(
          stale.map((n) => n.id),
          false,
        );
    }
  }
  return sent;
}
