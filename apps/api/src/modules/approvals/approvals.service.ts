import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { LibraryBase, locked, type Actor } from '../library/library.base.js';
import { findDocument, type DocumentDto, type DocumentRow } from '../library/library.repo.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { adminScope, type Principal } from '../rbac/principal.js';
import {
  describeApprovers,
  WorkflowsService,
  type ApproverColumns,
  type ApproverDto,
} from './workflows.service.js';

export type ApprovalStatus = 'in_progress' | 'approved' | 'rejected' | 'changes_requested' | 'cancelled';
export type StepStatus = 'waiting' | 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'skipped';
export type Decision = 'approve' | 'reject' | 'request_changes';
export type Box = 'to-review' | 'mine' | 'all';

const OPEN: ApprovalStatus[] = ['in_progress', 'changes_requested'];
/** Company-level roles approve for every department. */
const COMPANY_ROLES = new Set(['super_admin', 'company_admin']);

interface ApprovalRow {
  id: number;
  uuid: string;
  document_id: number;
  version_id: number;
  workflow_id: number;
  submitted_by: number;
  title: string;
  note: string | null;
  status: ApprovalStatus;
  current_step_order: number;
  submitted_at: Date;
  completed_at: Date | null;
}
const APPROVAL_COLUMNS = [
  'a.id',
  'a.uuid',
  'a.document_id',
  'a.version_id',
  'a.workflow_id',
  'a.submitted_by',
  'a.title',
  'a.note',
  'a.status',
  'a.current_step_order',
  'a.submitted_at',
  'a.completed_at',
] as const;

interface StepRow extends ApproverColumns {
  id: number;
  approval_id: number;
  step_order: number;
  name: string;
  status: StepStatus;
  decided_by: number | null;
  decided_at: Date | null;
  due_at: Date | null;
}
const STEP_COLUMNS = [
  'id',
  'approval_id',
  'step_order',
  'name',
  'approver_type',
  'approver_role_id',
  'approver_user_id',
  'approver_group_id',
  'approver_department_id',
  'status',
  'decided_by',
  'decided_at',
  'due_at',
] as const;

interface UserRef {
  uuid: string;
  displayName: string;
}

export interface ApprovalSummaryDto {
  uuid: string;
  title: string;
  status: ApprovalStatus;
  document: { uuid: string; name: string; extension: string } | null;
  workflow: { id: number; name: string };
  submittedBy: UserRef | null;
  submittedAt: string;
  completedAt: string | null;
  versionNumber: number;
  stepCount: number;
  currentStep: { order: number; name: string; approver: string; dueAt: string | null } | null;
}

export interface ApprovalStepDto {
  id: number;
  order: number;
  name: string;
  status: StepStatus;
  approver: ApproverDto;
  decidedBy: UserRef | null;
  decidedAt: string | null;
  dueAt: string | null;
}

export interface ApprovalDetailDto extends ApprovalSummaryDto {
  note: string | null;
  steps: ApprovalStepDto[];
  comments: {
    id: number;
    action: 'submit' | 'comment' | 'approve' | 'reject' | 'request_changes' | 'cancel' | 'resubmit';
    comment: string | null;
    user: UserRef | null;
    stepName: string | null;
    createdAt: string;
  }[];
  documentDetail: DocumentDto | null;
  isCurrentVersion: boolean;
  lockDocument: boolean;
  canDecide: boolean;
  canCancel: boolean;
  canResubmit: boolean;
}

const lockReason = (title: string) => `Under approval: ${title}`.slice(0, 255);
const dueAt = (hours: number | null | undefined) => (hours ? new Date(Date.now() + hours * 3600_000) : null);

/**
 * Document approvals (docs/04 §3.8). One approval binds one exact version; steps are a snapshot of
 * the workflow at submission. Only the current step's eligible approvers decide, never the
 * submitter. State: in_progress → approved | rejected | changes_requested (→ resubmit) | cancelled.
 */
export class ApprovalsService extends LibraryBase {
  readonly workflows: WorkflowsService;
  private readonly notifications: NotificationsService;

  constructor(ctx: AppContext) {
    super(ctx);
    this.workflows = new WorkflowsService(ctx);
    this.notifications = new NotificationsService(ctx.db);
  }

  // -------------------------------------------------------------------------
  // Eligibility
  // -------------------------------------------------------------------------

  /** Whether `p` is one of the people a step is assigned to (ignores the submitter rule). */
  isAssignee(p: Principal, step: ApproverColumns): boolean {
    if (!p.active) return false;
    switch (step.approver_type) {
      case 'user':
      case 'department_head':
        return step.approver_user_id === p.userId;
      case 'group':
        return step.approver_group_id !== null && p.groupIds.has(step.approver_group_id);
      case 'role':
        return p.roles.some(
          (r) =>
            r.roleId === step.approver_role_id &&
            (step.approver_department_id === null ||
              COMPANY_ROLES.has(r.code) ||
              (r.departmentId ?? p.primaryDepartmentId) === step.approver_department_id),
        );
    }
  }

  /** Active users a step is assigned to (for notifications and the "nobody can approve" check). */
  async assignees(step: ApproverColumns, trx: Knex = this.db): Promise<number[]> {
    const active = (q: Knex.QueryBuilder) => q.where('u.status', 'active');
    switch (step.approver_type) {
      case 'user':
      case 'department_head':
        return step.approver_user_id
          ? ((await active(trx('users as u').where('u.id', step.approver_user_id)).pluck('u.id')) as number[])
          : [];
      case 'group':
        return (await active(
          trx('user_group_members as m')
            .join('users as u', 'u.id', 'm.user_id')
            .where('m.group_id', step.approver_group_id),
        ).pluck('u.id')) as number[];
      case 'role': {
        const q = trx('user_roles as ur')
          .join('users as u', 'u.id', 'ur.user_id')
          .join('roles as r', 'r.id', 'ur.role_id')
          .where('ur.role_id', step.approver_role_id);
        if (step.approver_department_id !== null) {
          const dept = step.approver_department_id;
          q.where((w) =>
            w
              .whereIn('r.code', [...COMPANY_ROLES])
              .orWhere('ur.department_id', dept)
              .orWhere((x) => x.whereNull('ur.department_id').where('u.department_id', dept)),
          );
        }
        return [...new Set((await active(q).pluck('u.id')) as number[])];
      }
    }
  }

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------

  private approvalRow(where: { uuid: string } | { id: number }, trx: Knex = this.db, forUpdate = false) {
    const q = trx('approvals as a')
      .where('uuid' in where ? { 'a.uuid': where.uuid } : { 'a.id': where.id })
      .first<ApprovalRow | undefined>(...APPROVAL_COLUMNS);
    return forUpdate ? q.forUpdate() : q;
  }

  private steps(approvalIds: number[], trx: Knex = this.db): Promise<StepRow[]> {
    if (!approvalIds.length) return Promise.resolve([]);
    return trx('approval_steps')
      .whereIn('approval_id', approvalIds)
      .orderBy(['approval_id', 'step_order'])
      .select<StepRow[]>(...STEP_COLUMNS);
  }

  /** Loads an approval the principal may see: anyone who can view the document, plus the submitter. */
  private async visible(p: Principal, uuid: string) {
    const approval = await this.approvalRow({ uuid });
    if (!approval) throw notFound('APPROVAL_NOT_FOUND', 'Approval not found');
    const doc = (await findDocument(this.db, { id: approval.document_id }))!;
    const perms = await this.resolver(p).document(doc);
    if (approval.submitted_by !== p.userId && !perms.has('document.view')) {
      throw notFound('APPROVAL_NOT_FOUND', 'Approval not found');
    }
    return { approval, doc, perms };
  }

  // -------------------------------------------------------------------------
  // Submit
  // -------------------------------------------------------------------------

  async submit(
    actor: Actor,
    documentUuid: string,
    input: { workflowId: number; title: string; note?: string | null },
  ): Promise<ApprovalDetailDto> {
    const p = actor.principal;
    const { row: doc, perms } = await this.documentFor(this.resolver(p), documentUuid, 'document.view');
    if (doc.is_locked) throw locked();
    if (!perms.has('document.edit'))
      throw forbidden('Only people who can edit a document can submit it for approval');
    if (!doc.current_version_id) throw badRequest('NO_VERSION', 'The document has no content yet');

    const workflow = await this.db('approval_workflows')
      .where({ id: input.workflowId, is_active: 1 })
      .where((w) => w.whereNull('department_id').orWhere('department_id', doc.department_id))
      .first<{ id: number; name: string; lock_document: number } | undefined>('id', 'name', 'lock_document');
    if (!workflow)
      throw badRequest('WORKFLOW_NOT_AVAILABLE', 'This workflow can’t be used for this document');

    const template = await this.db('approval_workflow_steps')
      .where({ workflow_id: workflow.id })
      .orderBy('step_order')
      .select<(ApproverColumns & { step_order: number; name: string; due_in_hours: number | null })[]>(
        'step_order',
        'name',
        'approver_type',
        'approver_role_id',
        'approver_user_id',
        'approver_group_id',
        'approver_department_id',
        'due_in_hours',
      );
    if (!template.length) throw badRequest('WORKFLOW_NEEDS_STEPS', 'This workflow has no steps');

    // Resolve the snapshot: "the document's department" and department heads become concrete.
    const snapshot: (ApproverColumns & { step_order: number; name: string; due_in_hours: number | null })[] =
      [];
    for (const t of template) {
      const s = { ...t };
      if (s.approver_type === 'department_head' || s.approver_type === 'role') {
        s.approver_department_id = t.approver_department_id ?? doc.department_id;
      }
      if (s.approver_type === 'department_head') {
        const dept = s.approver_department_id
          ? await this.db('departments')
              .where({ id: s.approver_department_id })
              .first<{ name: string; head_user_id: number | null }>('name', 'head_user_id')
          : undefined;
        if (!dept) {
          throw new AppError(
            422,
            'NO_APPROVER',
            `Step ${t.step_order} (“${t.name}”) needs a department, but this document isn’t in one`,
          );
        }
        if (!dept.head_user_id) {
          throw new AppError(
            422,
            'NO_APPROVER',
            `Step ${t.step_order} (“${t.name}”): ${dept.name} has no department head`,
          );
        }
        s.approver_user_id = dept.head_user_id;
      }
      const people = (await this.assignees(s)).filter((id) => id !== p.userId);
      if (!people.length) {
        throw new AppError(
          422,
          'NO_APPROVER',
          `Step ${t.step_order} (“${t.name}”) has nobody who can approve it (you can’t approve your own submission)`,
        );
      }
      snapshot.push(s);
    }

    const existing = await this.db('approvals')
      .where({ document_id: doc.id })
      .whereIn('status', OPEN)
      .first('id');
    if (existing) throw conflict('APPROVAL_IN_PROGRESS', 'This document already has an approval in progress');

    const uuid = randomUUID();
    await this.db.transaction(async (trx) => {
      // Re-check inside the transaction: two submissions at once must not both start.
      const current = await trx('documents')
        .where({ id: doc.id })
        .forUpdate()
        .first<{ is_locked: number; current_version_id: number }>('is_locked', 'current_version_id');
      if (current.is_locked) throw locked();
      const open = await trx('approvals').where({ document_id: doc.id }).whereIn('status', OPEN).first('id');
      if (open) throw conflict('APPROVAL_IN_PROGRESS', 'This document already has an approval in progress');
      const [id] = await trx('approvals').insert({
        uuid,
        document_id: doc.id,
        version_id: current.current_version_id,
        workflow_id: workflow.id,
        submitted_by: p.userId,
        title: input.title,
        note: input.note ?? null,
        status: 'in_progress',
        current_step_order: 1,
        submitted_at: new Date(),
      });
      await trx('approval_steps').insert(
        snapshot.map((s) => ({
          approval_id: id,
          step_order: s.step_order,
          name: s.name,
          approver_type: s.approver_type,
          approver_role_id: s.approver_role_id,
          approver_user_id: s.approver_user_id,
          approver_group_id: s.approver_group_id,
          approver_department_id: s.approver_department_id,
          status: s.step_order === 1 ? 'pending' : 'waiting',
          due_at: s.step_order === 1 ? dueAt(s.due_in_hours) : null,
        })),
      );
      await trx('approval_comments').insert({
        approval_id: id,
        user_id: p.userId,
        action: 'submit',
        comment: input.note ?? null,
      });
      await trx('documents')
        .where({ id: doc.id })
        .update({
          status: 'in_review',
          ...(workflow.lock_document ? { is_locked: 1, lock_reason: lockReason(input.title) } : {}),
          // An open co-editing session ends: the next editor opens the (now locked) document fresh.
          edit_key: null,
        });
      await this.notifyStep(trx, { id: id!, uuid, title: input.title }, snapshot[0]!, doc, p.userId);
      return id!;
    });
    await this.audit(actor, 'approval.submitted', doc, uuid, { workflow: workflow.name, title: input.title });
    return this.detail(p, uuid);
  }

  private async notifyStep(
    trx: Knex,
    approval: { id: number; uuid: string; title: string },
    step: ApproverColumns & { name: string },
    doc: Pick<DocumentRow, 'name'>,
    actorId: number,
  ) {
    const submitter = await trx('approvals')
      .where({ id: approval.id })
      .first<{ submitted_by: number }>('submitted_by');
    const people = (await this.assignees(step, trx)).filter((id) => id !== submitter?.submitted_by);
    await this.notifications.notify(
      people,
      {
        type: 'approval.requested',
        title: `Approval needed: ${doc.name}`,
        body: `${approval.title} · ${step.name}`,
        entityType: 'approval',
        entityUuid: approval.uuid,
        actorId,
      },
      trx,
    );
  }

  // -------------------------------------------------------------------------
  // Decisions
  // -------------------------------------------------------------------------

  async decide(actor: Actor, uuid: string, input: { action: Decision; comment?: string | null }) {
    const p = actor.principal;
    const { approval: seen, doc, perms } = await this.visible(p, uuid);
    if (!perms.has('document.view')) throw notFound('APPROVAL_NOT_FOUND', 'Approval not found');
    const comment = input.comment?.trim() || null;
    if (input.action !== 'approve' && !comment) {
      throw badRequest('COMMENT_REQUIRED', 'Add a comment explaining your decision');
    }
    let outcome = 'in_progress' as ApprovalStatus;
    let nextStep: StepRow | undefined;
    await this.db.transaction(async (trx) => {
      const approval = (await this.approvalRow({ id: seen.id }, trx, true))!;
      if (approval.status !== 'in_progress')
        throw conflict('APPROVAL_NOT_PENDING', 'This approval is no longer waiting for a decision');
      const steps = await this.steps([approval.id], trx);
      const step = steps.find((s) => s.step_order === approval.current_step_order && s.status === 'pending');
      if (!step) throw conflict('APPROVAL_NOT_PENDING', 'This approval is no longer waiting for a decision');
      if (approval.submitted_by === p.userId)
        throw new AppError(403, 'SELF_APPROVAL', 'You can’t decide on your own submission');
      if (!this.isAssignee(p, step))
        throw new AppError(403, 'NOT_AN_APPROVER', 'This step isn’t assigned to you');

      const now = new Date();
      const stepStatus: StepStatus =
        input.action === 'approve'
          ? 'approved'
          : input.action === 'reject'
            ? 'rejected'
            : 'changes_requested';
      await trx('approval_steps')
        .where({ id: step.id })
        .update({ status: stepStatus, decided_by: p.userId, decided_at: now });
      await trx('approval_comments').insert({
        approval_id: approval.id,
        approval_step_id: step.id,
        user_id: p.userId,
        action: input.action,
        comment,
      });

      nextStep =
        input.action === 'approve' ? steps.find((s) => s.step_order === step.step_order + 1) : undefined;
      if (nextStep) {
        const template = await trx('approval_workflow_steps')
          .where({ workflow_id: approval.workflow_id, step_order: nextStep.step_order })
          .first<{ due_in_hours: number | null } | undefined>('due_in_hours');
        await trx('approval_steps')
          .where({ id: nextStep.id })
          .update({ status: 'pending', due_at: dueAt(template?.due_in_hours) });
        await trx('approvals').where({ id: approval.id }).update({ current_step_order: nextStep.step_order });
        await this.notifyStep(trx, approval, nextStep, doc, p.userId);
        return;
      }
      outcome =
        input.action === 'approve'
          ? 'approved'
          : input.action === 'reject'
            ? 'rejected'
            : 'changes_requested';
      await trx('approvals')
        .where({ id: approval.id })
        .update({ status: outcome, completed_at: outcome === 'changes_requested' ? null : now });
      if (outcome === 'rejected') {
        await trx('approval_steps')
          .where({ approval_id: approval.id, status: 'waiting' })
          .update({ status: 'skipped' });
      }
      await this.releaseDocument(
        trx,
        approval,
        outcome === 'approved' ? 'approved' : outcome === 'rejected' ? 'rejected' : 'draft',
      );
      const verb = { approved: 'approved', rejected: 'rejected', changes_requested: 'sent back for changes' }[
        outcome
      ];
      await this.notifications.notify(
        [approval.submitted_by],
        {
          type: `approval.${outcome}`,
          title: `${doc.name} was ${verb}`,
          body: comment ?? approval.title,
          entityType: 'approval',
          entityUuid: approval.uuid,
          actorId: p.userId,
        },
        trx,
      );
    });
    await this.audit(
      actor,
      `approval.${input.action === 'approve' ? 'step_approved' : input.action === 'reject' ? 'rejected' : 'changes_requested'}`,
      doc,
      uuid,
      {
        ...(outcome === 'approved' ? { completed: true } : {}),
        ...(nextStep ? { nextStep: nextStep.name } : {}),
      },
    );
    return this.detail(p, uuid);
  }

  /** Ends the review state on the document: status, and the lock this approval set (if any). */
  private async releaseDocument(trx: Knex, approval: ApprovalRow, status: 'approved' | 'rejected' | 'draft') {
    const doc = await trx('documents')
      .where({ id: approval.document_id })
      .forUpdate()
      .first<{ status: string; is_locked: number; lock_reason: string | null; current_version_id: number }>(
        'status',
        'is_locked',
        'lock_reason',
        'current_version_id',
      );
    const ours = Boolean(doc.is_locked) && doc.lock_reason === lockReason(approval.title);
    // "Approved" only describes the version that was approved; a later edit already made it a draft.
    const finalStatus =
      status === 'approved' && doc.current_version_id !== approval.version_id ? 'draft' : status;
    await trx('documents')
      .where({ id: approval.document_id })
      .update({ status: finalStatus, ...(ours ? { is_locked: 0, lock_reason: null } : {}) });
  }

  async resubmit(actor: Actor, uuid: string, note: string | null) {
    const p = actor.principal;
    const { approval: seen, doc } = await this.visible(p, uuid);
    if (seen.submitted_by !== p.userId) throw forbidden('Only the person who submitted it can resubmit');
    await this.db.transaction(async (trx) => {
      const approval = (await this.approvalRow({ id: seen.id }, trx, true))!;
      if (approval.status !== 'changes_requested')
        throw conflict('APPROVAL_NOT_RETURNED', 'Only approvals sent back for changes can be resubmitted');
      const current = await trx('documents')
        .where({ id: approval.document_id })
        .forUpdate()
        .first<{ current_version_id: number; deleted_at: Date | null; is_locked: number }>(
          'current_version_id',
          'deleted_at',
          'is_locked',
        );
      if (current.deleted_at) throw notFound('DOCUMENT_NOT_FOUND', 'Document not found');
      if (current.is_locked) throw locked();
      const workflow = await trx('approval_workflows')
        .where({ id: approval.workflow_id })
        .first<{ lock_document: number }>('lock_document');
      const steps = await this.steps([approval.id], trx);
      const first = steps[0]!;
      const template = await trx('approval_workflow_steps')
        .where({ workflow_id: approval.workflow_id, step_order: 1 })
        .first<{ due_in_hours: number | null } | undefined>('due_in_hours');
      await trx('approval_steps')
        .where({ approval_id: approval.id })
        .update({ status: 'waiting', decided_by: null, decided_at: null, due_at: null });
      await trx('approval_steps')
        .where({ id: first.id })
        .update({ status: 'pending', due_at: dueAt(template?.due_in_hours) });
      // The newest version is the one under review now.
      await trx('approvals').where({ id: approval.id }).update({
        status: 'in_progress',
        current_step_order: 1,
        version_id: current.current_version_id,
        completed_at: null,
      });
      await trx('approval_comments').insert({
        approval_id: approval.id,
        user_id: p.userId,
        action: 'resubmit',
        comment: note,
      });
      await trx('documents')
        .where({ id: approval.document_id })
        .update({
          status: 'in_review',
          edit_key: null,
          ...(workflow?.lock_document ? { is_locked: 1, lock_reason: lockReason(approval.title) } : {}),
        });
      await this.notifyStep(trx, approval, first, doc, p.userId);
    });
    await this.audit(actor, 'approval.resubmitted', doc, uuid);
    return this.detail(p, uuid);
  }

  async cancel(actor: Actor, uuid: string, comment: string | null) {
    const p = actor.principal;
    const { approval: seen, doc } = await this.visible(p, uuid);
    if (seen.submitted_by !== p.userId && !this.workflows.canManage(p, doc.department_id)) {
      throw forbidden('Only the submitter or a workflow administrator can cancel an approval');
    }
    await this.db.transaction(async (trx) => {
      const approval = (await this.approvalRow({ id: seen.id }, trx, true))!;
      if (!OPEN.includes(approval.status))
        throw conflict('APPROVAL_CLOSED', 'This approval is already finished');
      await trx('approvals')
        .where({ id: approval.id })
        .update({ status: 'cancelled', completed_at: new Date() });
      await trx('approval_steps')
        .where({ approval_id: approval.id })
        .whereIn('status', ['waiting', 'pending'])
        .update({ status: 'skipped' });
      await trx('approval_comments').insert({
        approval_id: approval.id,
        user_id: p.userId,
        action: 'cancel',
        comment,
      });
      await this.releaseDocument(trx, approval, 'draft');
      if (approval.submitted_by !== p.userId) {
        await this.notifications.notify(
          [approval.submitted_by],
          {
            type: 'approval.cancelled',
            title: `Approval cancelled: ${doc.name}`,
            body: comment ?? approval.title,
            entityType: 'approval',
            entityUuid: approval.uuid,
            actorId: p.userId,
          },
          trx,
        );
      }
    });
    await this.audit(actor, 'approval.cancelled', doc, uuid);
    return this.detail(p, uuid);
  }

  async comment(actor: Actor, uuid: string, text: string) {
    const p = actor.principal;
    const { approval, doc, perms } = await this.visible(p, uuid);
    if (approval.submitted_by !== p.userId && !perms.has('document.view')) throw forbidden();
    await this.db('approval_comments').insert({
      approval_id: approval.id,
      user_id: p.userId,
      action: 'comment',
      comment: text,
    });
    // Tell the submitter and whoever is deciding now.
    const steps = await this.steps([approval.id]);
    const current = steps.find((s) => s.status === 'pending');
    const people = [approval.submitted_by, ...(current ? await this.assignees(current) : [])];
    await this.notifications.notify(people, {
      type: 'approval.comment',
      title: `New comment on ${doc.name}`,
      body: text,
      entityType: 'approval',
      entityUuid: approval.uuid,
      actorId: p.userId,
    });
    return this.detail(p, uuid);
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  async list(p: Principal, box: Box, status?: ApprovalStatus): Promise<ApprovalSummaryDto[]> {
    const q = this.db('approvals as a').orderBy('a.submitted_at', 'desc').limit(300);
    if (status) q.where('a.status', status);
    if (box === 'mine') q.where('a.submitted_by', p.userId);
    if (box === 'to-review') {
      q.where('a.status', 'in_progress')
        .whereNot('a.submitted_by', p.userId)
        .whereExists((s) =>
          s
            .from('approval_steps as s')
            .whereRaw('s.approval_id = a.id AND s.step_order = a.current_step_order')
            .where('s.status', 'pending')
            .where((w) => {
              w.where('s.approver_user_id', p.userId);
              if (p.groupIds.size) w.orWhereIn('s.approver_group_id', [...p.groupIds]);
              if (p.roleIds.size) w.orWhereIn('s.approver_role_id', [...p.roleIds]);
            }),
        );
    }
    if (box === 'all' && !adminScope(p, 'admin.workflows.manage')) throw forbidden();
    const rows = await q.select<ApprovalRow[]>(...APPROVAL_COLUMNS);
    const steps = await this.steps(rows.map((r) => r.id));
    const resolver = this.resolver(p);
    const keep: ApprovalRow[] = [];
    for (const r of rows) {
      if (box === 'to-review') {
        const step = steps.find((s) => s.approval_id === r.id && s.step_order === r.current_step_order);
        if (!step || !this.isAssignee(p, step)) continue;
      }
      if (r.submitted_by !== p.userId) {
        const doc = await findDocument(this.db, { id: r.document_id });
        if (!doc || !(await resolver.document(doc)).has('document.view')) continue;
      }
      keep.push(r);
    }
    return this.summaries(keep, steps);
  }

  async forDocument(p: Principal, documentUuid: string): Promise<ApprovalSummaryDto[]> {
    const { row: doc } = await this.documentFor(this.resolver(p), documentUuid, 'document.view');
    const rows = await this.db('approvals as a')
      .where('a.document_id', doc.id)
      .orderBy('a.submitted_at', 'desc')
      .select<ApprovalRow[]>(...APPROVAL_COLUMNS);
    return this.summaries(rows, await this.steps(rows.map((r) => r.id)));
  }

  /** How many approvals are waiting for this user (sidebar badge). */
  async toReviewCount(p: Principal): Promise<number> {
    return (await this.list(p, 'to-review')).length;
  }

  private async users(ids: Iterable<number | null>): Promise<Map<number, UserRef>> {
    const list = [...new Set([...ids].filter((v): v is number => typeof v === 'number'))];
    const rows = list.length
      ? await this.db('users')
          .whereIn('id', list)
          .select<{ id: number; uuid: string; first_name: string; last_name: string }[]>(
            'id',
            'uuid',
            'first_name',
            'last_name',
          )
      : [];
    return new Map(rows.map((u) => [u.id, { uuid: u.uuid, displayName: `${u.first_name} ${u.last_name}` }]));
  }

  private async summaries(rows: ApprovalRow[], steps: StepRow[]): Promise<ApprovalSummaryDto[]> {
    if (!rows.length) return [];
    const [docs, workflows, versions, users, approvers] = await Promise.all([
      this.db('documents')
        .whereIn(
          'id',
          rows.map((r) => r.document_id),
        )
        .whereNull('deleted_at')
        .select<{ id: number; uuid: string; name: string; extension: string }[]>(
          'id',
          'uuid',
          'name',
          'extension',
        ),
      this.db('approval_workflows')
        .whereIn(
          'id',
          rows.map((r) => r.workflow_id),
        )
        .select<{ id: number; name: string }[]>('id', 'name'),
      this.db('document_versions')
        .whereIn(
          'id',
          rows.map((r) => r.version_id),
        )
        .select<{ id: number; version_number: number }[]>('id', 'version_number'),
      this.users(rows.map((r) => r.submitted_by)),
      describeApprovers(this.db, steps),
    ]);
    const doc = new Map(docs.map((d) => [d.id, d]));
    const wf = new Map(workflows.map((w) => [w.id, w]));
    const ver = new Map(versions.map((v) => [v.id, v.version_number]));
    return rows.map((r) => {
      const mine = steps.map((s, i) => ({ s, a: approvers[i]! })).filter(({ s }) => s.approval_id === r.id);
      const cur =
        r.status === 'in_progress' ? mine.find(({ s }) => s.step_order === r.current_step_order) : undefined;
      const d = doc.get(r.document_id);
      return {
        uuid: r.uuid,
        title: r.title,
        status: r.status,
        document: d ? { uuid: d.uuid, name: d.name, extension: d.extension } : null,
        workflow: wf.get(r.workflow_id)!,
        submittedBy: users.get(r.submitted_by) ?? null,
        submittedAt: r.submitted_at.toISOString(),
        completedAt: r.completed_at?.toISOString() ?? null,
        versionNumber: ver.get(r.version_id) ?? 0,
        stepCount: mine.length,
        currentStep: cur
          ? {
              order: cur.s.step_order,
              name: cur.s.name,
              approver: cur.a.label,
              dueAt: cur.s.due_at?.toISOString() ?? null,
            }
          : null,
      };
    });
  }

  async detail(p: Principal, uuid: string): Promise<ApprovalDetailDto> {
    const { approval, doc, perms } = await this.visible(p, uuid);
    const steps = await this.steps([approval.id]);
    const [summary] = await this.summaries([approval], steps);
    const [approvers, comments, workflow] = await Promise.all([
      describeApprovers(this.db, steps),
      this.db('approval_comments').where({ approval_id: approval.id }).orderBy('id').select<
        {
          id: number;
          action: ApprovalDetailDto['comments'][number]['action'];
          comment: string | null;
          user_id: number;
          approval_step_id: number | null;
          created_at: Date;
        }[]
      >('id', 'action', 'comment', 'user_id', 'approval_step_id', 'created_at'),
      this.db('approval_workflows')
        .where({ id: approval.workflow_id })
        .first<{ lock_document: number }>('lock_document'),
    ]);
    const users = await this.users([...steps.map((s) => s.decided_by), ...comments.map((c) => c.user_id)]);
    const current = steps.find((s) => s.step_order === approval.current_step_order && s.status === 'pending');
    let documentDetail: DocumentDto | null = null;
    if (!doc.deleted_at && perms.has('document.view')) {
      documentDetail = (await this.presenter(this.resolver(p)).documents([doc]))[0] ?? null;
    }
    return {
      ...summary!,
      note: approval.note,
      steps: steps.map((s, i) => ({
        id: s.id,
        order: s.step_order,
        name: s.name,
        status: s.status,
        approver: approvers[i]!,
        decidedBy: s.decided_by ? (users.get(s.decided_by) ?? null) : null,
        decidedAt: s.decided_at?.toISOString() ?? null,
        dueAt: s.due_at?.toISOString() ?? null,
      })),
      comments: comments.map((c) => ({
        id: c.id,
        action: c.action,
        comment: c.comment,
        user: users.get(c.user_id) ?? null,
        stepName: steps.find((s) => s.id === c.approval_step_id)?.name ?? null,
        createdAt: c.created_at.toISOString(),
      })),
      documentDetail: documentDetail ?? null,
      isCurrentVersion: doc.current_version_id === approval.version_id,
      lockDocument: Boolean(workflow?.lock_document),
      canDecide:
        approval.status === 'in_progress' &&
        approval.submitted_by !== p.userId &&
        perms.has('document.view') &&
        Boolean(current && this.isAssignee(p, current)),
      canCancel:
        OPEN.includes(approval.status) &&
        (approval.submitted_by === p.userId || this.workflows.canManage(p, doc.department_id)),
      canResubmit: approval.status === 'changes_requested' && approval.submitted_by === p.userId,
    };
  }

  private audit(
    actor: Actor,
    action: string,
    doc: DocumentRow,
    approvalUuid: string,
    details?: Record<string, unknown>,
  ) {
    return this.ctx.audit.record({
      actorId: actor.principal.userId,
      action,
      entityType: 'approval',
      entityId: doc.id,
      entityLabel: doc.name,
      departmentId: doc.department_id,
      ip: actor.meta.ip,
      userAgent: actor.meta.userAgent,
      details: { approval: approvalUuid, document: doc.uuid, ...details },
    });
  }
}
