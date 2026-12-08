import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import { principalOf, requirePermission } from '../rbac/rbac.middleware.js';
import { AuditAdminService } from './audit.admin.service.js';
import { OverviewService, toBackupSummary } from './overview.service.js';
import { RETENTION_ACTIONS, RetentionService } from './retention.service.js';
import { SettingsAdminService, settingsPatchSchema } from './settings.admin.service.js';

/** Byte-order mark so Excel reads the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);
const date = z.coerce.date();
const cursor = z.coerce.number().int().positive().optional();
const limit = z.coerce.number().int().min(1).max(200).default(50);

const auditFilters = z.object({
  actor: z.string().uuid().optional(),
  action: z
    .string()
    .trim()
    .max(64)
    .regex(/^[a-z0-9_.]*$/, 'Letters, digits, dots and underscores only')
    .optional(),
  entityType: z.string().trim().max(32).optional(),
  department: z.coerce.number().int().positive().optional(),
  from: date.optional(),
  to: date.optional(),
});

const policyBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    departmentId: z.number().int().positive().nullable().default(null),
    categoryId: z.number().int().positive().nullable().default(null),
    retainDays: z.number().int().min(1).max(36_500),
    action: z.enum(RETENTION_ACTIONS),
    isActive: z.boolean().default(true),
  })
  .strict();

const schemas = {
  audit: { query: auditFilters.extend({ before: cursor, limit }) },
  auditExport: { query: auditFilters },
  logins: {
    query: z.object({
      failed: z.enum(['true', 'false']).optional(),
      account: z.string().trim().max(254).optional(),
      from: date.optional(),
      to: date.optional(),
      before: cursor,
      limit,
    }),
  },
  settings: { body: settingsPatchSchema },
  createPolicy: { body: policyBody },
  updatePolicy: {
    params: z.object({ id: z.coerce.number().int().positive() }),
    body: policyBody.partial().refine((v) => Object.keys(v).length > 0, 'Nothing to change'),
  },
  backups: {
    query: z.object({
      job: z.enum(['mysql_dump', 'files_snapshot', 'integrity_check', 'restore_test']).optional(),
      status: z.enum(['running', 'success', 'warning', 'failed']).optional(),
      before: cursor,
      limit,
    }),
  },
};

/** Administration: overview, activity log, login history, settings, retention, backups (docs/04 §3.10). */
export function adminRouter(ctx: AppContext): Router {
  const router = Router();
  const signedIn = authenticate(ctx);
  const overview = new OverviewService(ctx);
  const audit = new AuditAdminService(ctx);
  const settings = new SettingsAdminService(ctx);
  const retention = new RetentionService(ctx);
  const need = (code: Parameters<typeof requirePermission>[1]) => requirePermission(ctx, code);

  router.get('/admin/overview', signedIn, need('admin.storage.view'), async (req, res) => {
    res.json(await overview.overview(await principalOf(ctx, req)));
  });

  router.get(
    '/admin/audit',
    signedIn,
    need('admin.audit.view'),
    validate(schemas.audit),
    async (req, res) => {
      const { query } = validated<typeof schemas.audit>(req);
      res.json(await audit.audit(await principalOf(ctx, req), query));
    },
  );
  router.get(
    '/admin/audit/export',
    signedIn,
    need('admin.audit.view'),
    validate(schemas.auditExport),
    async (req, res) => {
      const { query } = validated<typeof schemas.auditExport>(req);
      const csv = await audit.exportCsv(await principalOf(ctx, req), query, requestMeta(req));
      res
        .set('Content-Type', 'text/csv; charset=utf-8')
        .set(
          'Content-Disposition',
          `attachment; filename="activity-log-${new Date().toISOString().slice(0, 10)}.csv"`,
        )
        .set('Cache-Control', 'no-store')
        // A byte-order mark so Excel reads the file as UTF-8.
        .send(BOM + csv);
    },
  );
  router.get(
    '/admin/login-history',
    signedIn,
    need('admin.audit.view'),
    validate(schemas.logins),
    async (req, res) => {
      const { query } = validated<typeof schemas.logins>(req);
      res.json(
        await audit.loginHistory(await principalOf(ctx, req), {
          ...query,
          failed: query.failed === undefined ? undefined : query.failed === 'true',
        }),
      );
    },
  );

  router.get('/admin/settings', signedIn, need('admin.settings.manage'), async (req, res) => {
    res.json(await settings.get(await principalOf(ctx, req)));
  });
  router.put(
    '/admin/settings',
    signedIn,
    need('admin.settings.manage'),
    validate(schemas.settings),
    async (req, res) => {
      const { body } = validated<typeof schemas.settings>(req);
      res.json(await settings.update(await principalOf(ctx, req), body, requestMeta(req)));
    },
  );

  router.get('/admin/retention-policies', signedIn, need('admin.retention.manage'), async (req, res) => {
    res.json(await retention.list(await principalOf(ctx, req)));
  });
  router.post(
    '/admin/retention-policies',
    signedIn,
    need('admin.retention.manage'),
    validate(schemas.createPolicy),
    async (req, res) => {
      const { body } = validated<typeof schemas.createPolicy>(req);
      res.status(201).json(await retention.create(await principalOf(ctx, req), body, requestMeta(req)));
    },
  );
  router.patch(
    '/admin/retention-policies/:id',
    signedIn,
    need('admin.retention.manage'),
    validate(schemas.updatePolicy),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.updatePolicy>(req);
      res.json(await retention.update(await principalOf(ctx, req), params.id, body, requestMeta(req)));
    },
  );

  router.get(
    '/admin/backups',
    signedIn,
    need('admin.backups.view'),
    validate(schemas.backups),
    async (req, res) => {
      const { query } = validated<typeof schemas.backups>(req);
      const q = ctx
        .db('backup_runs')
        .orderBy('id', 'desc')
        .limit(query.limit + 1);
      if (query.job) q.where({ job: query.job });
      if (query.status) q.where({ status: query.status });
      if (query.before) q.where('id', '<', query.before);
      const rows = await q.select(
        'id',
        'job',
        'target',
        'status',
        'started_at',
        'finished_at',
        'bytes',
        'snapshot_id',
        'message',
      );
      const items = rows.slice(0, query.limit).map((r: Record<string, unknown>) => ({
        id: Number(r.id),
        snapshotId: (r.snapshot_id as string | null) ?? null,
        ...toBackupSummary(r as unknown as Parameters<typeof toBackupSummary>[0]),
      }));
      res.json({
        items,
        nextCursor: rows.length > query.limit ? items[items.length - 1]!.id : null,
        latest: await overview.lastBackups(),
      });
    },
  );

  return router;
}
