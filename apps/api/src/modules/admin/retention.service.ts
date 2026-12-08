import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { adminScope, canAdministerDepartment, type Principal } from '../rbac/principal.js';

export const RETENTION_ACTIONS = ['flag_for_review', 'archive', 'move_to_recycle_bin'] as const;
export type RetentionAction = (typeof RETENTION_ACTIONS)[number];

export interface PolicyInput {
  name: string;
  departmentId: number | null;
  categoryId: number | null;
  retainDays: number;
  action: RetentionAction;
  isActive: boolean;
}

export interface PolicyDto extends PolicyInput {
  id: number;
  department: { id: number; code: string; name: string } | null;
  category: { id: number; name: string } | null;
  /** Documents the policy would act on if the job ran now. */
  matchingDocuments: number;
  createdAt: string;
  updatedAt: string;
}

interface PolicyRow {
  id: number;
  name: string;
  department_id: number | null;
  category_id: number | null;
  retain_days: number;
  action: RetentionAction;
  is_active: number;
  created_at: Date;
  updated_at: Date;
}

/** Documents a policy currently applies to (`documents as d` joined to its folder). */
export function policyMatches(db: Knex, policy: PolicyRow, now: Date): Knex.QueryBuilder {
  const q = db('documents as d')
    .join('folders as f', 'f.id', 'd.folder_id')
    .whereNull('d.deleted_at')
    .whereNull('f.deleted_at')
    .whereRaw(
      "NOT EXISTS (SELECT 1 FROM folders zf WHERE zf.deleted_at IS NOT NULL AND f.path LIKE CONCAT(zf.path, '%'))",
    )
    // Documents under review or locked are left alone until that is over.
    .where('d.is_locked', 0)
    .whereNot('d.status', 'in_review')
    .whereRaw('COALESCE(d.last_modified_at, d.created_at) < ?', [
      new Date(now.getTime() - policy.retain_days * 86_400_000),
    ]);
  if (policy.department_id !== null) q.where('d.department_id', policy.department_id);
  if (policy.category_id !== null) q.where('d.category_id', policy.category_id);
  if (policy.action === 'flag_for_review') q.whereNull('d.retention_flagged_at');
  if (policy.action === 'archive') q.whereNot('d.status', 'archived');
  if (policy.action === 'move_to_recycle_bin') {
    // retention_until is a "keep at least until" date (e.g. a legal hold).
    q.where((w) => w.whereNull('d.retention_until').orWhere('d.retention_until', '<', now));
  }
  return q;
}

const COLUMNS = [
  'id',
  'name',
  'department_id',
  'category_id',
  'retain_days',
  'action',
  'is_active',
  'created_at',
  'updated_at',
] as const;

/** GET/POST/PATCH /admin/retention-policies (admin.retention.manage). */
export class RetentionService {
  constructor(private readonly ctx: AppContext) {}

  private assertDepartment(p: Principal, departmentId: number | null) {
    const scope = adminScope(p, 'admin.retention.manage');
    if (!scope) throw forbidden();
    if (
      departmentId === null
        ? scope.scope !== 'company'
        : !canAdministerDepartment(p, 'admin.retention.manage', departmentId)
    )
      throw forbidden();
  }

  async list(p: Principal, now = new Date()): Promise<PolicyDto[]> {
    const scope = adminScope(p, 'admin.retention.manage');
    if (!scope) throw forbidden();
    const q = this.ctx
      .db('retention_policies')
      .orderBy('name')
      .select<PolicyRow[]>(...COLUMNS);
    if (scope.scope !== 'company') q.whereIn('department_id', [...scope.departmentIds]);
    return this.dtos(await q, now);
  }

  async create(p: Principal, input: PolicyInput, meta: RequestMeta): Promise<PolicyDto> {
    this.assertDepartment(p, input.departmentId);
    await this.assertRefs(input.departmentId, input.categoryId);
    const [id] = await this.ctx.db('retention_policies').insert({
      name: input.name,
      department_id: input.departmentId,
      category_id: input.categoryId,
      retain_days: input.retainDays,
      action: input.action,
      is_active: input.isActive ? 1 : 0,
      created_by: p.userId,
    });
    await this.record(p, 'retention.policy_created', Number(id), input.name, input.departmentId, meta, {
      ...input,
    });
    return this.one(Number(id));
  }

  async update(p: Principal, id: number, patch: Partial<PolicyInput>, meta: RequestMeta): Promise<PolicyDto> {
    const row = await this.ctx
      .db('retention_policies')
      .where({ id })
      .first<PolicyRow | undefined>(...COLUMNS);
    if (!row) throw notFound('POLICY_NOT_FOUND', 'Retention policy not found');
    this.assertDepartment(p, row.department_id);
    if (patch.departmentId !== undefined) this.assertDepartment(p, patch.departmentId);
    await this.assertRefs(patch.departmentId ?? null, patch.categoryId ?? null);
    const changes: Record<string, unknown> = {};
    if (patch.name !== undefined) changes.name = patch.name;
    if (patch.departmentId !== undefined) changes.department_id = patch.departmentId;
    if (patch.categoryId !== undefined) changes.category_id = patch.categoryId;
    if (patch.retainDays !== undefined) changes.retain_days = patch.retainDays;
    if (patch.action !== undefined) changes.action = patch.action;
    if (patch.isActive !== undefined) changes.is_active = patch.isActive ? 1 : 0;
    if (Object.keys(changes).length) await this.ctx.db('retention_policies').where({ id }).update(changes);
    await this.record(
      p,
      'retention.policy_updated',
      id,
      patch.name ?? row.name,
      patch.departmentId ?? row.department_id,
      meta,
      {
        ...patch,
      },
    );
    return this.one(id);
  }

  private async one(id: number): Promise<PolicyDto> {
    const rows = await this.ctx
      .db('retention_policies')
      .where({ id })
      .select<PolicyRow[]>(...COLUMNS);
    return (await this.dtos(rows, new Date()))[0]!;
  }

  private async assertRefs(departmentId: number | null, categoryId: number | null) {
    if (departmentId !== null && !(await this.ctx.db('departments').where({ id: departmentId }).first('id')))
      throw badRequest('VALIDATION_ERROR', 'Unknown department');
    if (categoryId !== null && !(await this.ctx.db('categories').where({ id: categoryId }).first('id')))
      throw badRequest('VALIDATION_ERROR', 'Unknown category');
  }

  private async dtos(rows: PolicyRow[], now: Date): Promise<PolicyDto[]> {
    const [departments, categories, counts] = await Promise.all([
      this.ctx.db('departments').select<{ id: number; code: string; name: string }[]>('id', 'code', 'name'),
      this.ctx.db('categories').select<{ id: number; name: string }[]>('id', 'name'),
      Promise.all(
        rows.map(async (r) =>
          Number((await policyMatches(this.ctx.db, r, now).count<{ n: number }[]>({ n: 'd.id' }))[0]?.n ?? 0),
        ),
      ),
    ]);
    return rows.map((r, i) => {
      const dept = departments.find((d) => d.id === r.department_id);
      const cat = categories.find((c) => c.id === r.category_id);
      return {
        id: r.id,
        name: r.name,
        departmentId: r.department_id,
        categoryId: r.category_id,
        retainDays: r.retain_days,
        action: r.action,
        isActive: Boolean(r.is_active),
        department: dept ? { id: dept.id, code: dept.code, name: dept.name } : null,
        category: cat ? { id: cat.id, name: cat.name } : null,
        matchingDocuments: counts[i]!,
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    });
  }

  private record(
    p: Principal,
    action: string,
    id: number,
    label: string,
    departmentId: number | null,
    meta: RequestMeta,
    details: Record<string, unknown>,
  ) {
    return this.ctx.audit.record({
      actorId: p.userId,
      action,
      entityType: 'retention_policy',
      entityId: id,
      entityLabel: label,
      departmentId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      details,
    });
  }
}

const BATCH = 500;

const NOTICE: Record<RetentionAction, { type: string; title: (name: string) => string; body: string }> = {
  flag_for_review: {
    type: 'document.retention_review',
    title: (n) => `Review needed: ${n}`,
    body: 'This document has reached its retention period. Check whether it is still needed.',
  },
  archive: {
    type: 'document.retention_archived',
    title: (n) => `Archived: ${n}`,
    body: 'This document reached its retention period and was archived.',
  },
  move_to_recycle_bin: {
    type: 'document.retention_recycled',
    title: (n) => `Moved to the Recycle Bin: ${n}`,
    body: 'This document reached its retention period. Restore it from the Recycle Bin if it is still needed.',
  },
};

/**
 * Applies every active retention policy (hourly). Each run handles at most BATCH documents per
 * policy, so a new policy that matches years of files catches up over a few runs.
 */
export async function applyRetentionPolicies(ctx: AppContext, now = new Date()): Promise<number> {
  const policies = await ctx
    .db('retention_policies')
    .where({ is_active: 1 })
    .orderBy('id')
    .select<PolicyRow[]>(...COLUMNS);
  const recycleDays = await ctx.settings.get('recycle_bin_days');
  let total = 0;
  for (const policy of policies) {
    const docs = await policyMatches(ctx.db, policy, now)
      .orderBy('d.id')
      .limit(BATCH)
      .select<{ id: number; uuid: string; name: string; owner_id: number; department_id: number | null }[]>(
        'd.id',
        'd.uuid',
        'd.name',
        'd.owner_id',
        'd.department_id',
      );
    for (const doc of docs) {
      const update =
        policy.action === 'flag_for_review'
          ? { retention_flagged_at: now }
          : policy.action === 'archive'
            ? { status: 'archived' }
            : {
                deleted_at: now,
                deleted_by: null,
                purge_after: new Date(now.getTime() + recycleDays * 86_400_000),
              };
      // Re-check the match inside the update so a document changed meanwhile is skipped.
      const changed = await policyMatches(ctx.db, policy, now)
        .where('d.id', doc.id)
        .update(Object.fromEntries(Object.entries(update).map(([k, v]) => [`d.${k}`, v])));
      if (!changed) continue;
      total++;
      if (policy.action === 'move_to_recycle_bin')
        await ctx.db('favourites').where({ document_id: doc.id }).delete();
      await ctx.audit.record({
        actorId: null,
        action: `document.retention_${policy.action}`,
        entityType: 'document',
        entityId: doc.id,
        entityLabel: doc.name,
        departmentId: doc.department_id,
        details: { uuid: doc.uuid, policyId: policy.id, policy: policy.name, retainDays: policy.retain_days },
      });
      const notice = NOTICE[policy.action];
      await ctx.notifications.notify([doc.owner_id], {
        type: notice.type,
        title: notice.title(doc.name),
        body: notice.body,
        entityType: 'document',
        entityUuid: doc.uuid,
        data: { policy: policy.name },
      });
    }
  }
  if (total) ctx.logger.info({ documents: total }, 'Retention policies applied');
  return total;
}
