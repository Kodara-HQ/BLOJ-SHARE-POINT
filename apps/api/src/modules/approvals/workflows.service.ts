import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { isDuplicateKey } from '../library/library.repo.js';
import { adminScope, canAdministerDepartment, type Principal } from '../rbac/principal.js';

export const APPROVER_TYPES = ['department_head', 'role', 'user', 'group'] as const;
export type ApproverType = (typeof APPROVER_TYPES)[number];
export const MAX_STEPS = 10;

export interface StepInput {
  name: string;
  approverType: ApproverType;
  roleCode?: string | null;
  userUuid?: string | null;
  groupId?: number | null;
  /** For department_head and role steps: null = the document's department. */
  departmentId?: number | null;
  dueInHours?: number | null;
}

export interface WorkflowInput {
  name: string;
  description?: string | null;
  departmentId?: number | null;
  lockDocument?: boolean;
  isActive?: boolean;
  steps: StepInput[];
}

export interface Ref {
  id: number;
  name: string;
}
export interface ApproverDto {
  type: ApproverType;
  role: { code: string; name: string } | null;
  user: { uuid: string; displayName: string } | null;
  group: Ref | null;
  department: (Ref & { code: string }) | null;
  /** Human-readable summary, e.g. "Department Head of Finance". */
  label: string;
}
export interface WorkflowStepDto {
  order: number;
  name: string;
  approver: ApproverDto;
  dueInHours: number | null;
}
export interface WorkflowDto {
  id: number;
  name: string;
  description: string | null;
  department: (Ref & { code: string }) | null;
  lockDocument: boolean;
  isActive: boolean;
  steps: WorkflowStepDto[];
  activeApprovals: number;
}

export interface ApproverColumns {
  approver_type: ApproverType;
  approver_role_id: number | null;
  approver_user_id: number | null;
  approver_group_id: number | null;
  approver_department_id: number | null;
}

/** Labels approver columns (shared by templates and approval snapshots). */
export async function describeApprovers(db: Knex, rows: ApproverColumns[]): Promise<ApproverDto[]> {
  const ids = (k: keyof ApproverColumns) => [
    ...new Set(rows.map((r) => r[k]).filter((v): v is number => typeof v === 'number')),
  ];
  const [roles, users, groups, depts] = await Promise.all([
    db('roles')
      .whereIn('id', ids('approver_role_id'))
      .select<{ id: number; code: string; name: string }[]>('id', 'code', 'name'),
    db('users')
      .whereIn('id', ids('approver_user_id'))
      .select<{ id: number; uuid: string; first_name: string; last_name: string }[]>(
        'id',
        'uuid',
        'first_name',
        'last_name',
      ),
    db('user_groups').whereIn('id', ids('approver_group_id')).select<Ref[]>('id', 'name'),
    db('departments')
      .whereIn('id', ids('approver_department_id'))
      .select<(Ref & { code: string })[]>('id', 'name', 'code'),
  ]);
  const role = new Map(roles.map((r) => [r.id, r]));
  const user = new Map(users.map((u) => [u.id, u]));
  const group = new Map(groups.map((g) => [g.id, g]));
  const dept = new Map(depts.map((d) => [d.id, d]));
  return rows.map((r) => {
    const ro = r.approver_role_id ? role.get(r.approver_role_id) : undefined;
    const u = r.approver_user_id ? user.get(r.approver_user_id) : undefined;
    const g = r.approver_group_id ? group.get(r.approver_group_id) : undefined;
    const d = r.approver_department_id ? dept.get(r.approver_department_id) : undefined;
    const userDto = u ? { uuid: u.uuid, displayName: `${u.first_name} ${u.last_name}` } : null;
    const where = d ? d.name : 'the document’s department';
    const label =
      r.approver_type === 'department_head'
        ? userDto && d
          ? `${userDto.displayName} (Head of ${d.name})`
          : `Department Head of ${where}`
        : r.approver_type === 'role'
          ? `${ro?.name ?? 'Role'}${ro && ['super_admin', 'company_admin'].includes(ro.code) ? '' : ` in ${where}`}`
          : r.approver_type === 'user'
            ? (userDto?.displayName ?? 'Removed user')
            : `Group: ${g?.name ?? 'removed group'}`;
    return {
      type: r.approver_type,
      role: ro ? { code: ro.code, name: ro.name } : null,
      user: userDto,
      group: g ?? null,
      department: d ?? null,
      label,
    };
  });
}

interface WorkflowRow {
  id: number;
  name: string;
  description: string | null;
  department_id: number | null;
  lock_document: number;
  is_active: number;
}

/** Approval workflow templates (docs/04 §3.8). Steps are copied onto each approval when submitted. */
export class WorkflowsService {
  private readonly db: Knex;

  constructor(private readonly ctx: AppContext) {
    this.db = ctx.db;
  }

  canManage(p: Principal, departmentId: number | null): boolean {
    if (departmentId === null) return adminScope(p, 'admin.workflows.manage')?.scope === 'company';
    return canAdministerDepartment(p, 'admin.workflows.manage', departmentId);
  }

  /**
   * Admins see every workflow they manage; everyone else only active ones, optionally narrowed to
   * those usable for a department (company-wide ones plus that department's own).
   */
  async list(p: Principal, opts: { departmentId?: number | null; usableOnly?: boolean } = {}) {
    const q = this.db('approval_workflows').orderBy('name');
    const manager = Boolean(adminScope(p, 'admin.workflows.manage'));
    if (opts.usableOnly || !manager) {
      q.where('is_active', 1);
      if (opts.departmentId !== undefined) {
        q.where((w) => {
          w.whereNull('department_id');
          if (opts.departmentId !== null) w.orWhere('department_id', opts.departmentId);
        });
      }
    }
    const rows = await q.select<WorkflowRow[]>(
      'id',
      'name',
      'description',
      'department_id',
      'lock_document',
      'is_active',
    );
    const visible =
      opts.usableOnly || !manager ? rows : rows.filter((r) => this.canManage(p, r.department_id));
    return this.dtos(visible);
  }

  async get(id: number): Promise<WorkflowDto> {
    const row = await this.db('approval_workflows')
      .where({ id })
      .first<WorkflowRow | undefined>(
        'id',
        'name',
        'description',
        'department_id',
        'lock_document',
        'is_active',
      );
    if (!row) throw notFound('WORKFLOW_NOT_FOUND', 'Workflow not found');
    return (await this.dtos([row]))[0]!;
  }

  private async dtos(rows: WorkflowRow[]): Promise<WorkflowDto[]> {
    if (!rows.length) return [];
    const wfIds = rows.map((r) => r.id);
    const [steps, depts, counts] = await Promise.all([
      this.db('approval_workflow_steps')
        .whereIn('workflow_id', wfIds)
        .orderBy(['workflow_id', 'step_order'])
        .select<
          (ApproverColumns & {
            workflow_id: number;
            step_order: number;
            name: string;
            due_in_hours: number | null;
          })[]
        >(
          'workflow_id',
          'step_order',
          'name',
          'approver_type',
          'approver_role_id',
          'approver_user_id',
          'approver_group_id',
          'approver_department_id',
          'due_in_hours',
        ),
      this.db('departments').select<(Ref & { code: string })[]>('id', 'name', 'code'),
      this.db('approvals')
        .whereIn('workflow_id', wfIds)
        .whereIn('status', ['in_progress', 'changes_requested'])
        .groupBy('workflow_id')
        .select<{ workflow_id: number; n: number }[]>('workflow_id', this.db.raw('COUNT(*) as n')),
    ]);
    const approvers = await describeApprovers(this.db, steps);
    const dept = new Map(depts.map((d) => [d.id, d]));
    const active = new Map(counts.map((c) => [c.workflow_id, Number(c.n)]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      department: r.department_id ? (dept.get(r.department_id) ?? null) : null,
      lockDocument: Boolean(r.lock_document),
      isActive: Boolean(r.is_active),
      activeApprovals: active.get(r.id) ?? 0,
      steps: steps
        .map((s, i) => ({ s, a: approvers[i]! }))
        .filter(({ s }) => s.workflow_id === r.id)
        .map(({ s, a }) => ({ order: s.step_order, name: s.name, approver: a, dueInHours: s.due_in_hours })),
    }));
  }

  /** Validates steps and turns them into approver columns. */
  private async stepRows(steps: StepInput[]) {
    if (!steps.length) throw badRequest('WORKFLOW_NEEDS_STEPS', 'Add at least one approval step');
    if (steps.length > MAX_STEPS)
      throw badRequest('TOO_MANY_STEPS', `A workflow can have at most ${MAX_STEPS} steps`);
    const rows = [];
    for (const [i, s] of steps.entries()) {
      const at = `Step ${i + 1}`;
      const row: ApproverColumns & { step_order: number; name: string; due_in_hours: number | null } = {
        step_order: i + 1,
        name: s.name,
        approver_type: s.approverType,
        approver_role_id: null,
        approver_user_id: null,
        approver_group_id: null,
        approver_department_id: null,
        due_in_hours: s.dueInHours ?? null,
      };
      if (typeof s.departmentId === 'number' && ['department_head', 'role'].includes(s.approverType)) {
        const d = await this.db('departments').where({ id: s.departmentId }).first('id');
        if (!d) throw badRequest('DEPARTMENT_NOT_FOUND', `${at}: unknown department`);
        row.approver_department_id = s.departmentId;
      }
      if (s.approverType === 'role') {
        const role = s.roleCode
          ? await this.db('roles')
              .where({ code: s.roleCode })
              .first<{ id: number; code: string }>('id', 'code')
          : undefined;
        if (!role) throw badRequest('ROLE_NOT_FOUND', `${at}: choose a role`);
        if (['viewer'].includes(role.code))
          throw badRequest('ROLE_CANNOT_APPROVE', `${at}: viewers can’t approve`);
        row.approver_role_id = role.id;
      } else if (s.approverType === 'user') {
        const user = s.userUuid
          ? await this.db('users')
              .where({ uuid: s.userUuid })
              .whereNot('status', 'deactivated')
              .first<{ id: number }>('id')
          : undefined;
        if (!user) throw badRequest('USER_NOT_FOUND', `${at}: choose an active user`);
        row.approver_user_id = user.id;
      } else if (s.approverType === 'group') {
        const group = s.groupId
          ? await this.db('user_groups').where({ id: s.groupId }).first('id')
          : undefined;
        if (!group) throw badRequest('GROUP_NOT_FOUND', `${at}: choose a group`);
        row.approver_group_id = s.groupId!;
      }
      rows.push(row);
    }
    return rows;
  }

  async create(p: Principal, meta: RequestMeta, input: WorkflowInput): Promise<WorkflowDto> {
    const departmentId = input.departmentId ?? null;
    if (!this.canManage(p, departmentId)) throw forbidden();
    const steps = await this.stepRows(input.steps);
    let id: number;
    try {
      id = await this.db.transaction(async (trx) => {
        const [wid] = await trx('approval_workflows').insert({
          name: input.name,
          description: input.description ?? null,
          department_id: departmentId,
          lock_document: input.lockDocument === false ? 0 : 1,
          is_active: input.isActive === false ? 0 : 1,
          created_by: p.userId,
        });
        await trx('approval_workflow_steps').insert(steps.map((s) => ({ ...s, workflow_id: wid })));
        return wid!;
      });
    } catch (err) {
      if (isDuplicateKey(err, 'uq_workflows_name'))
        throw conflict('WORKFLOW_NAME_TAKEN', 'A workflow with this name already exists');
      throw err;
    }
    await this.audit(p, meta, 'workflow.created', id, input.name);
    return this.get(id);
  }

  /**
   * Updates a template. Running approvals keep the steps they were submitted with, so changing
   * a template never changes an approval in progress.
   */
  async update(
    p: Principal,
    meta: RequestMeta,
    id: number,
    input: Partial<WorkflowInput>,
  ): Promise<WorkflowDto> {
    const current = await this.db('approval_workflows')
      .where({ id })
      .first<WorkflowRow | undefined>('id', 'name', 'department_id');
    if (!current) throw notFound('WORKFLOW_NOT_FOUND', 'Workflow not found');
    if (!this.canManage(p, current.department_id)) throw forbidden();
    const departmentId = input.departmentId === undefined ? current.department_id : input.departmentId;
    if (!this.canManage(p, departmentId)) throw forbidden();
    const steps = input.steps ? await this.stepRows(input.steps) : null;
    try {
      await this.db.transaction(async (trx) => {
        await trx('approval_workflows')
          .where({ id })
          .update({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.departmentId !== undefined ? { department_id: departmentId } : {}),
            ...(input.lockDocument !== undefined ? { lock_document: input.lockDocument ? 1 : 0 } : {}),
            ...(input.isActive !== undefined ? { is_active: input.isActive ? 1 : 0 } : {}),
          });
        if (steps) {
          await trx('approval_workflow_steps').where({ workflow_id: id }).delete();
          await trx('approval_workflow_steps').insert(steps.map((s) => ({ ...s, workflow_id: id })));
        }
      });
    } catch (err) {
      if (isDuplicateKey(err, 'uq_workflows_name'))
        throw conflict('WORKFLOW_NAME_TAKEN', 'A workflow with this name already exists');
      throw err;
    }
    await this.audit(p, meta, 'workflow.updated', id, input.name ?? current.name, {
      changed: Object.keys(input),
    });
    return this.get(id);
  }

  private audit(p: Principal, meta: RequestMeta, action: string, id: number, name: string, details?: object) {
    return this.ctx.audit.record({
      actorId: p.userId,
      action,
      entityType: 'workflow',
      entityId: id,
      entityLabel: name,
      ip: meta.ip,
      userAgent: meta.userAgent,
      details: details as Record<string, unknown> | undefined,
    });
  }
}
