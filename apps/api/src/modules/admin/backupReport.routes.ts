import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { notFound, unauthorized } from '../../lib/errors.js';
import { validate, validated } from '../../middleware/validate.js';

/**
 * POST /internal/backups/report — run reports from the PowerShell backup scripts
 * (deploy/backup, docs/07 §7). Each report becomes a `backup_runs` row, which feeds
 * Administration → Backups and the Overview page. Failures and warnings notify everyone
 * who may view backup reports.
 *
 * Guarded three ways: the shared BACKUP_REPORT_TOKEN (no token configured = the route does not
 * exist), the request must come from this machine, and it must not have passed through Caddy
 * (which adds X-Forwarded-For). Caddy also refuses /api/v1/internal/* outright.
 */

export const BACKUP_JOBS = ['mysql_dump', 'files_snapshot', 'integrity_check', 'restore_test'] as const;
export type BackupJob = (typeof BACKUP_JOBS)[number];

export const JOB_LABELS: Record<BackupJob, string> = {
  mysql_dump: 'Database dump',
  files_snapshot: 'Document snapshot',
  integrity_check: 'Backup integrity check',
  restore_test: 'Restore drill',
};

const MAX_DETAILS_CHARS = 16_000;

export const backupReportSchema = z.object({
  job: z.enum(BACKUP_JOBS),
  target: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/, 'letters, digits, . _ - only'),
  status: z.enum(['running', 'success', 'warning', 'failed']),
  startedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true }).nullish(),
  bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
  snapshotId: z.string().trim().max(100).nullish(),
  message: z.string().trim().max(1000).nullish(),
  details: z
    .record(z.string(), z.unknown())
    .refine((d) => JSON.stringify(d).length <= MAX_DETAILS_CHARS, 'details are too large')
    .nullish(),
});
export type BackupReport = z.infer<typeof backupReportSchema>;

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Constant-time comparison of the presented bearer token with the configured one. */
export function tokenMatches(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  return timingSafeEqual(digest(presented), digest(expected));
}

function fromThisMachine(req: Request): boolean {
  return LOOPBACK.has(req.socket.remoteAddress ?? '') && req.headers['x-forwarded-for'] === undefined;
}

/** Converts an ISO timestamp to the UTC DATETIME the database stores. */
const toUtc = (iso: string) => new Date(iso);

export async function recordBackupRun(ctx: AppContext, report: BackupReport): Promise<number> {
  const [id] = (await ctx.db('backup_runs').insert({
    job: report.job,
    target: report.target,
    status: report.status,
    started_at: toUtc(report.startedAt),
    finished_at: report.finishedAt ? toUtc(report.finishedAt) : null,
    bytes: report.bytes ?? null,
    snapshot_id: report.snapshotId ?? null,
    message: report.message ?? null,
    details: report.details ? JSON.stringify(report.details) : null,
  })) as number[];

  if (report.status === 'failed' || report.status === 'warning') {
    const holders = await ctx
      .db('user_roles as ur')
      .join('role_permissions as rp', 'rp.role_id', 'ur.role_id')
      .join('permissions as p', 'p.id', 'rp.permission_id')
      .where('p.code', 'admin.backups.view')
      .where('rp.scope', 'company')
      .distinct<{ user_id: number }[]>('ur.user_id');
    const label = JOB_LABELS[report.job];
    await ctx.notifications.notify(
      holders.map((h) => h.user_id),
      {
        type: `backup.${report.status}`,
        title:
          report.status === 'failed'
            ? `${label} failed (${report.target})`
            : `${label} finished with warnings (${report.target})`,
        body: report.message ?? 'See Administration → Backups for details.',
        data: { job: report.job, target: report.target, runId: id },
      },
    );
  }
  ctx.logger[report.status === 'failed' ? 'error' : report.status === 'warning' ? 'warn' : 'info'](
    { job: report.job, target: report.target, status: report.status, runId: id },
    'Backup run reported',
  );
  return id!;
}

export function backupReportRouter(ctx: AppContext): Router {
  const router = Router();
  const schemas = { body: backupReportSchema };
  router.post(
    '/internal/backups/report',
    (req, _res, next) => {
      const expected = ctx.env.BACKUP_REPORT_TOKEN;
      // Without a configured token, or from anywhere but this machine, the route does not exist.
      if (!expected || !fromThisMachine(req)) return next(notFound('ROUTE_NOT_FOUND', 'Route not found'));
      const header = req.headers.authorization;
      const presented = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
      if (!tokenMatches(presented, expected)) return next(unauthorized('Invalid backup report token'));
      next();
    },
    validate(schemas),
    async (req, res) => {
      const { body } = validated<typeof schemas>(req);
      res.status(201).json({ id: await recordBackupRun(ctx, body) });
    },
  );
  return router;
}
